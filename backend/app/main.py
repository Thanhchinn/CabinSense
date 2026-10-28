"""
CabinGuard AI - Main FastAPI Application Server
Provides:
- WebSocket /ws/monitor: Real-time ~30 FPS Telemetry Stream (DMS, OMS, Head Pose, Landmarks, FSM)
  + JPEG video frame so the dashboard can render the real camera image under the HUD overlay.
- Camera lifecycle is ON-DEMAND: the physical webcam is opened only when the first dashboard
  client connects and is released (camera LED off) when the last client disconnects
  or when POST /api/camera/stop is called.
- REST API:
    * GET /health & GET /api/system/status
    * GET/PUT /api/settings
    * GET /api/events & GET /api/events/{id}
    * POST /api/calibration/apply
    * POST /api/camera/start | /api/camera/stop | /api/camera/source
- Static File Serving for forensic clips (/data/events) and snapshots (/data/snapshots)
"""

import os
import time
import json
import base64
import asyncio
import threading
import numpy as np
import cv2
from datetime import datetime
from typing import Any, Annotated
from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from ultralytics import YOLO

# Local imports
from app.core.camera import CameraStream
from app.core.fsm import SafetyFSM
from app.cv.dms import FacialLandmarksSynthesizer, PerclosTracker
from app.cv.oms import OccupantAnalyzer
from app.database import DatabaseManager

# Base directories
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "..", "data")
EVENTS_DIR = os.path.join(DATA_DIR, "events")
SNAPSHOTS_DIR = os.path.join(DATA_DIR, "snapshots")
WEIGHTS_PATH = os.path.join(BASE_DIR, "weights", "yolo11n-pose.pt")

os.makedirs(EVENTS_DIR, exist_ok=True)
os.makedirs(SNAPSHOTS_DIR, exist_ok=True)

# JPEG quality for frames streamed to dashboard (local network, ~25-40KB/frame)
STREAM_JPEG_QUALITY = 70

# Global State Singletons
db = DatabaseManager()
camera_stream: CameraStream | None = None
camera_source: Any = 0
camera_lock = threading.Lock()
active_clients = 0
model: YOLO | None = None
fsm: SafetyFSM | None = None
landmarks_synth = FacialLandmarksSynthesizer()
perclos_tracker = PerclosTracker(window_seconds=60)
occupant_analyzer = OccupantAnalyzer(is_lhd=True)

# Performance metrics
global_stats = {
    "fps": 0.0,
    "latency_ms": 0.0,
    "last_state": "SAFE",
    "driver_detected": False,
}


# --- Camera lifecycle helpers (on-demand open / release) ---

def start_camera() -> CameraStream:
    """Open the webcam if it is not already running."""
    global camera_stream
    with camera_lock:
        if camera_stream is None or not camera_stream.is_running:
            print(f"[CabinGuard AI] Opening camera source {camera_source}...", flush=True)
            camera_stream = CameraStream(src=camera_source, target_width=640, target_height=480, fps=30)
            camera_stream.start()
        return camera_stream


def stop_camera():
    """Release the webcam so the OS camera indicator turns off."""
    global camera_stream
    with camera_lock:
        if camera_stream is not None:
            print("[CabinGuard AI] Releasing camera...", flush=True)
            camera_stream.stop()
            camera_stream = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global model, fsm, camera_source
    print("[CabinGuard AI] Initializing Edge AI Server...", flush=True)

    settings = db.get_settings()
    camera_source = settings.get("camera_index", 0)

    fsm = SafetyFSM(
        ear_threshold=settings.get("ear_threshold", 0.22),
        microsleep_duration=settings.get("microsleep_sec", 1.5),
        yawn_mar_threshold=settings.get("yawn_mar_threshold", 0.55),
        yawn_duration=settings.get("yawn_sec", 1.2),
        yaw_threshold=settings.get("yaw_limit", 25.0),
        pitch_down_threshold=settings.get("pitch_limit", 18.0),
        perclos_threshold=settings.get("perclos_threshold", 0.15),
    )

    if os.path.exists(WEIGHTS_PATH):
        print(f"[CabinGuard AI] Loading YOLOv11-Pose from {WEIGHTS_PATH}...", flush=True)
        model = YOLO(WEIGHTS_PATH)
        model(np.zeros((320, 320, 3), dtype=np.uint8), imgsz=320, verbose=False)
        print("[CabinGuard AI] Model warmed up successfully!", flush=True)
    else:
        print(f"[CabinGuard AI] ERROR: Model file not found at {WEIGHTS_PATH}", flush=True)

    # Camera is NOT opened here: it opens on demand when the dashboard connects.
    print("[CabinGuard AI] Ready. Camera will open when the dashboard presses [Bật Camera].", flush=True)

    yield

    stop_camera()
    print("[CabinGuard AI] Server stopped cleanly.", flush=True)


app = FastAPI(title="CabinGuard AI - Edge AI Server", version="1.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/data/events", StaticFiles(directory=EVENTS_DIR), name="events")
app.mount("/data/snapshots", StaticFiles(directory=SNAPSHOTS_DIR), name="snapshots")


# --- Pydantic v2 Models ---

class SettingsUpdate(BaseModel):
    ear_threshold: float | None = None
    microsleep_sec: float | None = None
    yawn_mar_threshold: float | None = None
    yawn_sec: float | None = None
    perclos_threshold: float | None = None
    yaw_limit: float | None = None
    pitch_limit: float | None = None
    camera_index: int | None = None
    resolution: str | None = None
    mirror_mode: int | None = None
    buzzer_enabled: int | None = None


class SettingsResponse(BaseModel):
    id: int = 1
    ear_threshold: float = 0.22
    microsleep_sec: float = 1.5
    yawn_mar_threshold: float = 0.55
    yawn_sec: float = 1.2
    perclos_threshold: float = 0.15
    yaw_limit: float = 25.0
    pitch_limit: float = 18.0
    camera_index: int = 0
    resolution: str = "1280x720"
    video_source: str = "webcam"
    mirror_mode: int = 0
    buzzer_enabled: int = 1
    updated_at: str | None = None


class SystemStatusResponse(BaseModel):
    status: str
    camera_active: bool
    active_clients: int
    device: str
    model: str
    resolution: str
    fps: float
    latency_ms: float
    driver_state: str
    driver_detected: bool


class EventItemResponse(BaseModel):
    id: int
    timestamp: str
    event_type: str
    severity: str
    reason: str
    video_clip_path: str | None = None
    snapshot_path: str | None = None
    metrics_json: str | None = None
    metrics: dict[str, Any] = {}
    telemetry_series: list[dict[str, Any]] = []


class CalibrationRequest(BaseModel):
    profile_name: str
    baseline_ear: float
    baseline_mar: float
    baseline_yaw: float
    baseline_pitch: float


class CalibrationApplyResponse(BaseModel):
    status: str
    profile_id: int
    active_thresholds: dict[str, float]


class CameraSourceRequest(BaseModel):
    source: str


class CameraActionResponse(BaseModel):
    status: str
    source: str | None = None
    new_source: str | None = None


# --- REST API Endpoints ---

@app.get("/health", response_model=SystemStatusResponse)
@app.get("/api/system/status", response_model=SystemStatusResponse)
def get_system_status() -> SystemStatusResponse:
    is_active = camera_stream is not None and camera_stream.is_running
    return SystemStatusResponse(
        status="online",
        camera_active=is_active,
        active_clients=active_clients,
        device="CPU",
        model="YOLOv11n-Pose (2.9M params)",
        resolution="640x480",
        fps=global_stats["fps"] if is_active else 0.0,
        latency_ms=global_stats["latency_ms"] if is_active else 0.0,
        driver_state=global_stats["last_state"],
        driver_detected=global_stats["driver_detected"],
    )


@app.post("/api/camera/start", response_model=CameraActionResponse)
def api_camera_start() -> CameraActionResponse:
    start_camera()
    return CameraActionResponse(status="started", source=str(camera_source))


@app.post("/api/camera/stop", response_model=CameraActionResponse)
def api_camera_stop() -> CameraActionResponse:
    stop_camera()
    return CameraActionResponse(status="stopped")


@app.post("/api/camera/source", response_model=CameraActionResponse)
def switch_camera_source(req: CameraSourceRequest) -> CameraActionResponse:
    global camera_source
    was_running = camera_stream is not None
    camera_source = int(req.source) if req.source.isdigit() else req.source
    stop_camera()
    if was_running:
        start_camera()
    return CameraActionResponse(status="success", new_source=str(camera_source))


@app.get("/api/settings", response_model=SettingsResponse)
def get_settings() -> SettingsResponse:
    data = db.get_settings()
    return SettingsResponse(**data) if data else SettingsResponse()


@app.put("/api/settings", response_model=SettingsResponse)
def update_settings(payload: SettingsUpdate) -> SettingsResponse:
    updates = payload.model_dump(exclude_unset=True)
    updated = db.update_settings(updates)
    if fsm:
        mapping = {
            "ear_threshold": "ear_threshold",
            "microsleep_sec": "microsleep_duration",
            "yawn_mar_threshold": "yawn_mar_threshold",
            "yawn_sec": "yawn_duration",
            "perclos_threshold": "perclos_threshold",
            "yaw_limit": "yaw_threshold",
            "pitch_limit": "pitch_down_threshold",
        }
        for key, attr in mapping.items():
            if key in updates:
                setattr(fsm, attr, updates[key])
    return SettingsResponse(**updated) if updated else SettingsResponse()


@app.get("/api/events", response_model=list[EventItemResponse])
def list_events(
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0
) -> list[EventItemResponse]:
    events = db.get_events(limit=limit, offset=offset)
    return [EventItemResponse(**ev) for ev in events]


@app.get("/api/events/{event_id}", response_model=EventItemResponse)
def get_event(event_id: int) -> EventItemResponse:
    event = db.get_event_by_id(event_id)
    if not event:
        raise HTTPException(status_code=404, detail=f"Hồ sơ sự kiện #{event_id} không tồn tại")
    return EventItemResponse(**event)


@app.post("/api/calibration/apply", response_model=CalibrationApplyResponse)
def apply_calibration(req: CalibrationRequest) -> CalibrationApplyResponse:
    profile_id = db.save_calibration_profile(
        name=req.profile_name,
        ear=req.baseline_ear,
        mar=req.baseline_mar,
        yaw=req.baseline_yaw,
        pitch=req.baseline_pitch,
        set_active=True,
    )
    if fsm:
        fsm.ear_threshold = round(req.baseline_ear * 0.70, 3)
        fsm.yawn_mar_threshold = round(req.baseline_mar * 2.8, 3)
    return CalibrationApplyResponse(
        status="success",
        profile_id=profile_id,
        active_thresholds={
            "ear_threshold": fsm.ear_threshold if fsm else 0.22,
            "yawn_mar_threshold": fsm.yawn_mar_threshold if fsm else 0.55,
        },
    )


# --- Inference pipeline (runs in worker thread so the event loop stays responsive) ---

def _norm_box(box, w: int, h: int) -> list[float]:
    return [round(box[0] / w, 4), round(box[1] / h, 4), round(box[2] / w, 4), round(box[3] / h, 4)]


def process_frame(frame: np.ndarray) -> dict[str, Any]:
    """Run YOLO-Pose + DMS + OMS + FSM on one frame. Returns telemetry + raw values."""
    height, width = frame.shape[:2]

    t0 = time.perf_counter()
    results = model(frame, imgsz=320, verbose=False, conf=0.30)[0]
    det_ms = (time.perf_counter() - t0) * 1000

    raw_detections = []
    if results.boxes is not None and len(results.boxes) > 0:
        boxes = results.boxes.xyxy.cpu().numpy()
        kpts = results.keypoints.data.cpu().numpy() if results.keypoints is not None else []
        for b_idx in range(len(boxes)):
            k_data = kpts[b_idx] if len(kpts) > b_idx else np.zeros((17, 3))
            raw_detections.append({"bbox": boxes[b_idx].tolist(), "keypoints": k_data, "track_id": b_idx + 1})

    t1 = time.perf_counter()
    occupants = occupant_analyzer.analyze_persons(raw_detections, width, height, primary_is_driver=True)
    driver_occ = next((o for o in occupants if o["role"] == "driver"), None)
    driver_detected = driver_occ is not None

    ear, mar, perclos = 0.0, 0.0, 0.0
    yaw = pitch = roll = 0.0
    gaze_status = "Mất dấu khuôn mặt"
    landmarks50: list[list[float]] = []
    phone_detected = bool(driver_occ["phoneDetected"]) if driver_occ else False
    phones_bbox: list[list[float]] = []

    # Run high-precision DMS via MediaPipe FaceLandmarker (EAR, MAR, Head Pose, 50 Landmarks)
    dms_res = landmarks_synth.process_frame(
        frame=frame,
        t_now=time.time(),
        ear_thresh=fsm.ear_threshold if fsm else 0.22,
    )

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

    fsm_res = fsm.update(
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
            "seatbeltOk": bool(occ["seatbeltFastened"]),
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
    level_map = {"SAFE": "SAFE", "WARNING": "WARN", "CRITICAL": "DANGER", "NO_FACE": "WARN"}

    return {
        "fsm": fsm_res,
        "raw": {"ear": ear, "mar": mar, "perclos": perclos, "yaw": yaw, "pitch": pitch, "roll": roll,
                "phone": phone_detected, "occupants": len(occupants), "driver": driver_detected},
        "det_ms": det_ms,
        "kpt_ms": kpt_ms,
        "payload_core": {
            "state": {"level": level_map.get(fsm_res["state"], "SAFE"), "code": fsm_res["state"],
                      "bannerText": fsm_res["reason"]},
            "dms": {
                "faceDetected": driver_detected,
                "ear": round(ear, 3),
                "earThreshold": fsm.ear_threshold if fsm else 0.22,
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


def record_event(fsm_res: dict[str, Any], raw: dict[str, Any], frame: np.ndarray, cam: CameraStream):
    event_name = fsm_res["event_type"]
    ts_str = datetime.now().strftime("%Y%m%d_%H%M%S")
    clip_filename = f"{event_name}_{ts_str}.mp4"
    snapshot_filename = f"{event_name}_{ts_str}.jpg"
    saved_clip = cam.export_clip(os.path.join(EVENTS_DIR, clip_filename), duration_sec=5.0)
    cv2.imwrite(os.path.join(SNAPSHOTS_DIR, snapshot_filename), frame)
    db.log_safety_event(
        event_type=event_name,
        severity=fsm_res["severity"],
        reason=fsm_res["reason"],
        metrics={
            "ear": round(raw["ear"], 3), "mar": round(raw["mar"], 3), "perclos": round(raw["perclos"], 3),
            "yaw": round(raw["yaw"], 1), "pitch": round(raw["pitch"], 1), "roll": round(raw["roll"], 1),
            "occupants_count": raw["occupants"], "phone_detected": raw["phone"],
        },
        video_clip_path=f"/data/events/{clip_filename}" if saved_clip else None,
        snapshot_path=f"/data/snapshots/{snapshot_filename}",
    )
    print(f"[CabinGuard AI] Logged Event: {event_name} -> {clip_filename}", flush=True)


def encode_jpeg(frame: np.ndarray) -> str | None:
    ok, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), STREAM_JPEG_QUALITY])
    if not ok:
        return None
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


# --- WebSocket Telemetry Stream ---

@app.websocket("/ws/monitor")
async def monitor_telemetry_ws(websocket: WebSocket):
    global active_clients
    await websocket.accept()
    active_clients += 1
    print(f"[CabinGuard AI] Dashboard connected (clients={active_clients})", flush=True)

    # Open webcam on demand (in thread: DirectShow open can take ~1s)
    await asyncio.to_thread(start_camera)

    disconnected = asyncio.Event()

    async def client_listener():
        try:
            while True:
                msg = await websocket.receive_text()
                try:
                    data = json.loads(msg)
                    if data.get("action") == "ping":
                        await websocket.send_text(json.dumps({"action": "pong"}))
                except json.JSONDecodeError:
                    pass
        except Exception:
            pass
        finally:
            disconnected.set()

    listen_task = asyncio.create_task(client_listener())

    prev_time = time.time()
    frame_count = 0
    fps = 0.0
    last_frame_idx = -1

    try:
        while not disconnected.is_set():
            t_start = time.perf_counter()
            cam = camera_stream
            if cam is None or not cam.is_running or model is None:
                await asyncio.sleep(0.05)
                continue

            frame_obj = cam.read()
            if frame_obj is None or frame_obj.image is None or frame_obj.index == last_frame_idx:
                await asyncio.sleep(0.005)
                continue
            last_frame_idx = frame_obj.index
            frame = frame_obj.image
            height, width = frame.shape[:2]

            result = await asyncio.to_thread(process_frame, frame)
            fsm_res = result["fsm"]

            if fsm_res["should_trigger_event"] and fsm_res["event_type"]:
                await asyncio.to_thread(record_event, fsm_res, result["raw"], frame.copy(), cam)

            jpeg = await asyncio.to_thread(encode_jpeg, frame)

            frame_count += 1
            now = time.time()
            if now - prev_time >= 1.0:
                fps = frame_count / (now - prev_time)
                frame_count = 0
                prev_time = now

            total_ms = (time.perf_counter() - t_start) * 1000
            global_stats.update({
                "fps": round(fps, 1),
                "latency_ms": round(result["det_ms"], 1),
                "last_state": fsm_res["state"],
                "driver_detected": result["raw"]["driver"],
            })

            payload = {
                "frameId": frame_obj.index,
                "timestamp": round(now, 3),
                "perf": {
                    "fps": round(fps, 1),
                    "totalMs": round(total_ms, 1),
                    "detMs": round(result["det_ms"], 1),
                    "kptMs": round(result["kpt_ms"], 1),
                    "stgcnMs": 0.0,
                    "engine": "PyTorch CPU",
                },
                **result["payload_core"],
                "frame": jpeg,
                "frameSize": {"width": width, "height": height},
                "videoSource": cam.source_type,
            }
            await websocket.send_text(json.dumps(payload, default=lambda o: float(o) if hasattr(o, '__float__') else str(o)))

            # Throttle to ~30 FPS
            elapsed = time.perf_counter() - t_start
            await asyncio.sleep(max(0.001, (1.0 / 30.0) - elapsed))

    except WebSocketDisconnect:
        pass
    except Exception as e:
        print(f"[CabinGuard AI] WebSocket error: {e}", flush=True)
    finally:
        listen_task.cancel()
        active_clients = max(0, active_clients - 1)
        print(f"[CabinGuard AI] Dashboard disconnected (clients={active_clients})", flush=True)
        if active_clients == 0:
            # Last viewer left -> release webcam so the camera LED turns off
            await asyncio.to_thread(stop_camera)
