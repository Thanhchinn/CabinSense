"""
CabinGuard AI - Per-source inference pipeline
Each video source gets its own PipelineSession (FSM timers, EMA filters, PERCLOS window, OMS state),
so two dashboards / two drivers never mix their biometrics.
- Browser-webcam connections: one session per WebSocket connection.
- Server camera: ONE shared session; each camera frame is processed once and the result is
  shared by every viewer (events are recorded once, not once per viewer).
The YOLO model is shared by all sessions and guarded by a lock (Ultralytics predictors are not
thread-safe); MediaPipe detectors are per session.
"""

import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import numpy as np
from ultralytics import YOLO

from app.core.camera import FrameData
from app.core.fsm import SafetyFSM
from app.cv.dms import FacialLandmarksSynthesizer
from app.cv.oms import OccupantAnalyzer
from app.cv.phone import PhoneConfirmer, PhoneDetectorProtocol, PixelBox, search_box_around

LEVEL_MAP = {"SAFE": "SAFE", "WARNING": "WARN", "CRITICAL": "DANGER", "NO_FACE": "WARN", "CAMERA_FAULT": "DANGER"}


def _phone_search(
    driver_occ: dict[str, Any] | None, frame_shape: tuple[int, ...]
) -> tuple[bool, PixelBox | None]:
    """(pose cue, region around the driver's hand where a held phone must be visible)."""
    if driver_occ is None:
        return False, None
    pose_cue = bool(driver_occ["phoneDetected"]) or driver_occ.get("phoneBbox") is not None
    if not pose_cue:
        return False, None
    if driver_occ.get("phoneBbox"):
        bx1, by1, bx2, by2 = driver_occ["phoneBbox"]
        center = ((bx1 + bx2) / 2.0, (by1 + by2) / 2.0)
    else:
        wrists = [kp for kp in driver_occ["keypoints"] if kp["name"] in ("left_wrist", "right_wrist")]
        wrist = max(wrists, key=lambda kp: kp["confidence"])
        center = (wrist["x"], wrist["y"])
    body_height = driver_occ["bbox"][3] - driver_occ["bbox"][1]
    side = min(float(min(frame_shape[:2])), max(160.0, 0.6 * body_height))
    return True, search_box_around(center, side, frame_shape)


def _norm_box(box, w: int, h: int) -> list[float]:
    return [round(box[0] / w, 4), round(box[1] / h, 4), round(box[2] / w, 4), round(box[3] / h, 4)]


@dataclass(frozen=True)
class TelemetrySample:
    t: float
    # None while the driver's face is not visible (never a fake 0)
    ear: float | None
    mar: float | None
    yaw: float | None
    pitch: float | None


class TelemetryRing:
    """Last `max_seconds` of per-frame driver telemetry, used to store the curve around each event."""

    def __init__(self, max_seconds: float):
        self.max_seconds = max_seconds
        self._samples: deque[TelemetrySample] = deque()
        self._lock = threading.Lock()

    def append(self, sample: TelemetrySample):
        with self._lock:
            self._samples.append(sample)
            cutoff = sample.t - self.max_seconds
            while self._samples and self._samples[0].t < cutoff:
                self._samples.popleft()

    def window(self, start: float, end: float) -> list[TelemetrySample]:
        with self._lock:
            return [s for s in self._samples if start <= s.t <= end]


class PipelineSession:
    def __init__(
        self,
        model: YOLO,
        model_lock: threading.Lock,
        fsm_thresholds: dict[str, float],
        pose_zeros: tuple[float, float] = (0.0, 0.0),
        driver_roi: tuple[float, float, float, float] | None = None,
        clock: Callable[[], float] = time.monotonic,
        phone_detector: PhoneDetectorProtocol | None = None,
        telemetry_seconds: float = 12.0,
    ):
        self.model = model
        self.model_lock = model_lock
        # Injectable clock: live monitoring uses wall time, video replay (evals) uses video time
        self.clock = clock
        self.fsm = SafetyFSM(**fsm_thresholds, clock=clock)
        self.dms = FacialLandmarksSynthesizer(driver_roi=driver_roi)
        self.oms = OccupantAnalyzer(is_lhd=True, driver_roi=driver_roi)
        # Pose cues only propose phone use; the object detector must confirm it (see app.cv.phone)
        self.phone = PhoneConfirmer(phone_detector, clock)
        self.telemetry = TelemetryRing(telemetry_seconds)
        self.lock = threading.Lock()
        # Database id of the event of the currently open episode (owned by this session)
        self.open_event_id: int | None = None
        # Camera mounting offset (yaw0, pitch0) from the driver's calibration
        self.pose_zeros = pose_zeros

    def apply_thresholds(self, fsm_thresholds: dict[str, float]):
        with self.lock:
            for attr, value in fsm_thresholds.items():
                setattr(self.fsm, attr, value)

    def apply_pose_zeros(self, pose_zeros: tuple[float, float]):
        with self.lock:
            self.pose_zeros = pose_zeros

    def report_camera_fault(self, reason: str) -> dict[str, Any]:
        with self.lock:
            return self.fsm.report_camera_fault(reason)

    def process(self, frame: np.ndarray) -> dict[str, Any]:
        with self.lock:
            return self._process(frame)

    def _process(self, frame: np.ndarray) -> dict[str, Any]:
        """Run YOLO-Pose + DMS + OMS + FSM on one frame. Returns telemetry + raw values."""
        height, width = frame.shape[:2]

        t0 = time.perf_counter()
        with self.model_lock:
            results = self.model(frame, imgsz=320, verbose=False, conf=0.30)[0]
        det_ms = (time.perf_counter() - t0) * 1000

        raw_detections = []
        if results.boxes is not None and len(results.boxes) > 0:
            boxes = results.boxes.xyxy.cpu().numpy()
            kpts = results.keypoints.data.cpu().numpy() if results.keypoints is not None else []
            for b_idx in range(len(boxes)):
                k_data = kpts[b_idx] if len(kpts) > b_idx else np.zeros((17, 3))
                raw_detections.append({"bbox": boxes[b_idx].tolist(), "keypoints": k_data, "track_id": b_idx + 1})

        t1 = time.perf_counter()
        # DMS first: the driver's face (largest face in the driver-seat ROI) decides which body is the driver
        dms_res = self.dms.process_frame(
            frame=frame,
            t_now=self.clock(),
            ear_thresh=self.fsm.ear_threshold,
            calib_zeros=(self.pose_zeros[0], self.pose_zeros[1], 0.0),
        )
        perclos_ready = bool(dms_res.get("perclos_ready", False))

        occupants = self.oms.analyze_persons(
            raw_detections, width, height, primary_is_driver=True, frame=frame,
            driver_hint=dms_res.get("face_center_px"),
        )
        driver_occ = next((o for o in occupants if o["role"] == "driver"), None)
        driver_detected = driver_occ is not None

        ear, mar, perclos = 0.0, 0.0, 0.0
        yaw = pitch = roll = 0.0
        gaze_status = "Mất dấu khuôn mặt"
        landmarks50: list[list[float]] = []
        phone_box = self.phone.update(frame, *_phone_search(driver_occ, frame.shape))
        phone_detected = phone_box is not None
        phones_bbox: list[list[float]] = [_norm_box(phone_box.box, width, height)] if phone_box else []

        if dms_res["face_detected"]:
            driver_detected = True
            ear = dms_res["ear"]
            mar = dms_res["mar"]
            # Not judged until the PERCLOS window has enough data (no false alarm right after start)
            perclos = dms_res["perclos_60s_pct"] if perclos_ready else 0.0
            yaw = dms_res["head_pose"]["yaw"]
            pitch = dms_res["head_pose"]["pitch"]
            roll = dms_res["head_pose"]["roll"]
            gaze_status = dms_res["head_pose"]["gaze_status"]
            landmarks50 = dms_res.get("landmarks_50", [])

        # Seatbelt violation check: driver or any passenger explicitly unbelted
        unbelted = any(occ.get("seatbeltFastened") is False for occ in occupants)

        fsm_res = self.fsm.update(
            driver_detected=driver_detected, ear=ear, mar=mar, yaw=yaw, pitch=pitch,
            roll=roll, perclos=perclos, phone_detected=phone_detected, unbelted=unbelted,
        )
        kpt_ms = (time.perf_counter() - t1) * 1000
        face = bool(dms_res["face_detected"])
        self.telemetry.append(TelemetrySample(
            t=self.clock(),
            ear=round(ear, 3) if face else None,
            mar=round(mar, 3) if face else None,
            yaw=round(yaw, 1) if face else None,
            pitch=round(pitch, 1) if face else None,
        ))

        persons17 = []
        for occ in occupants:
            is_driver = occ["role"] == "driver"
            # Only a detector-confirmed phone is reported; a raised hand alone is normal behaviour
            action = occ["occupantStatus"]
            if action == "PHONE_USE" and not (is_driver and phone_detected):
                action = "NORMAL"
            persons17.append({
                "trackId": occ["trackId"],
                "role": "driver" if occ["role"] == "driver" else "passenger",
                "bbox": _norm_box(occ["bbox"], width, height),
                "keypoints": [
                    [round(kp["x"] / width, 4), round(kp["y"] / height, 4), kp["confidence"]]
                    for kp in occ["keypoints"]
                ],
                "seatbeltOk": occ["seatbeltFastened"],
                "phoneDetected": is_driver and phone_detected,
                "action": action,
            })

        driver_box = _norm_box(driver_occ["bbox"], width, height) if driver_occ else None
        if driver_box is None and landmarks50:
            xs = [pt[0] for pt in landmarks50]
            ys = [pt[1] for pt in landmarks50]
            driver_box = [
                max(0.0, round(min(xs) - 0.06, 4)),
                max(0.0, round(min(ys) - 0.10, 4)),
                min(1.0, round(max(xs) + 0.06, 4)),
                min(1.0, round(max(ys) + 0.08, 4)),
            ]

        return {
            "fsm": fsm_res,
            "raw": {"ear": ear, "mar": mar, "perclos": perclos, "yaw": yaw, "pitch": pitch, "roll": roll,
                    "face": bool(dms_res["face_detected"]),
                    "phone": phone_detected, "occupants": len(occupants), "driver": driver_detected},
            "det_ms": det_ms,
            "kpt_ms": kpt_ms,
            "payload_core": {
                "state": state_payload(fsm_res),
                "dms": {
                    "faceDetected": driver_detected,
                    "ear": round(ear, 3),
                    "earThreshold": self.fsm.ear_threshold,
                    "perclos60sPct": round(perclos * 100.0, 1),
                    "perclosReady": perclos_ready,
                    "perclosObservedSec": dms_res.get("perclos_observed_sec", 0.0),
                    "mar": round(mar, 3),
                    "headPose": {"yaw": round(yaw, 1), "pitch": round(pitch, 1), "roll": round(roll, 1),
                                 "gazeStatus": gaze_status},
                    "landmarks50": landmarks50,
                    "driverBbox": driver_box,
                },
                "oms": {
                    "totalOccupants": len(occupants),
                    "persons17kpts": persons17,
                    "phonesBbox": phones_bbox,
                },
            },
        }


def state_payload(fsm_res: dict[str, Any]) -> dict[str, Any]:
    return {"level": LEVEL_MAP.get(fsm_res["state"], "SAFE"), "code": fsm_res["state"], "bannerText": fsm_res["reason"]}


class SharedCameraPipeline:
    """Processes each server-camera frame once; concurrent viewers reuse the cached result."""

    def __init__(self, session: PipelineSession):
        self.session = session
        self._lock = threading.Lock()
        self._last_index = -1
        self._last_result: dict[str, Any] | None = None

    def process(self, frame_obj: FrameData) -> tuple[dict[str, Any], bool]:
        """Returns (result, fresh). Only the caller that got fresh=True handles events."""
        with self._lock:
            if frame_obj.index == self._last_index and self._last_result is not None:
                return self._last_result, False
            result = self.session.process(frame_obj.image)
            self._last_index = frame_obj.index
            self._last_result = result
            return result, True
