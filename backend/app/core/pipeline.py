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
from typing import Any

import numpy as np
from ultralytics import YOLO

from app.core.camera import FrameData
from app.core.fsm import SafetyFSM
from app.cv.dms import FacialLandmarksSynthesizer
from app.cv.oms import OccupantAnalyzer

LEVEL_MAP = {"SAFE": "SAFE", "WARNING": "WARN", "CRITICAL": "DANGER", "NO_FACE": "WARN", "CAMERA_FAULT": "DANGER"}


def _norm_box(box, w: int, h: int) -> list[float]:
    return [round(box[0] / w, 4), round(box[1] / h, 4), round(box[2] / w, 4), round(box[3] / h, 4)]


class PipelineSession:
    def __init__(self, model: YOLO, model_lock: threading.Lock, fsm_thresholds: dict[str, float]):
        self.model = model
        self.model_lock = model_lock
        self.fsm = SafetyFSM(**fsm_thresholds)
        self.dms = FacialLandmarksSynthesizer()
        self.oms = OccupantAnalyzer(is_lhd=True)
        self.lock = threading.Lock()
        # Database id of the event of the currently open episode (owned by this session)
        self.open_event_id: int | None = None

    def apply_thresholds(self, fsm_thresholds: dict[str, float]):
        with self.lock:
            for attr, value in fsm_thresholds.items():
                setattr(self.fsm, attr, value)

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
        occupants = self.oms.analyze_persons(raw_detections, width, height, primary_is_driver=True)
        driver_occ = next((o for o in occupants if o["role"] == "driver"), None)
        driver_detected = driver_occ is not None

        ear, mar, perclos = 0.0, 0.0, 0.0
        yaw = pitch = roll = 0.0
        gaze_status = "Mất dấu khuôn mặt"
        landmarks50: list[list[float]] = []
        phone_detected = bool(driver_occ["phoneDetected"]) if driver_occ else False
        phones_bbox: list[list[float]] = []

        # Run high-precision DMS via MediaPipe FaceLandmarker (EAR, MAR, Head Pose, 50 Landmarks)
        dms_res = self.dms.process_frame(frame=frame, t_now=time.time(), ear_thresh=self.fsm.ear_threshold)

        if dms_res["face_detected"]:
            driver_detected = True
            ear = dms_res["ear"]
            mar = dms_res["mar"]
            perclos = dms_res["perclos_60s_pct"]
            yaw = dms_res["head_pose"]["yaw"]
            pitch = dms_res["head_pose"]["pitch"]
            roll = dms_res["head_pose"]["roll"]
            gaze_status = dms_res["head_pose"]["gaze_status"]
            landmarks50 = dms_res.get("landmarks_50", [])

        if driver_detected and raw_detections and phone_detected:
            k = raw_detections[0]["keypoints"]
            rw = k[10, :2]
            phones_bbox.append(_norm_box([rw[0] - 25, rw[1] - 40, rw[0] + 25, rw[1] + 40], width, height))

        fsm_res = self.fsm.update(
            driver_detected=driver_detected, ear=ear, mar=mar, yaw=yaw, pitch=pitch,
            roll=roll, perclos=perclos, phone_detected=phone_detected,
        )
        kpt_ms = (time.perf_counter() - t1) * 1000

        persons17 = []
        for occ in occupants:
            persons17.append({
                "trackId": occ["trackId"],
                "role": "driver" if occ["role"] == "driver" else "passenger",
                "bbox": _norm_box(occ["bbox"], width, height),
                "keypoints": [
                    [round(kp["x"] / width, 4), round(kp["y"] / height, 4), kp["confidence"]]
                    for kp in occ["keypoints"]
                ],
                # None = unknown (seatbelt detection not implemented)
                "seatbeltOk": occ["seatbeltFastened"],
                "action": occ["occupantStatus"],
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
