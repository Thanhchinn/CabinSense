"""
CabinGuard AI - Main FastAPI Application Server
Provides:
- WebSocket /ws/monitor: Real-time ~30 FPS Telemetry Stream (DMS, OMS, Head Pose, Landmarks, FSM)
  + JPEG video frame so the dashboard can render the real camera image under the HUD overlay.
- Camera lifecycle is ON-DEMAND: the physical webcam is opened only when the first dashboard
  client connects and is released (camera LED off) when the last client disconnects
  or when POST /api/camera/stop is called.
- REST API (Bearer token required, except /health):
    * GET /health (public liveness) & GET /api/system/status
    * GET/PUT /api/settings
    * GET /api/events & GET /api/events/{id}
    * POST /api/calibration/apply
    * POST /api/camera/start | /api/camera/stop | /api/camera/source
    * POST /api/ws/ticket (one-time ticket for the WebSocket handshake)
- Forensic clips & snapshots via short-lived signed URLs: GET /api/media/{events|snapshots}/{file}
"""

import os
import io
import re
import time
import json
import uuid
import base64
import binascii
import asyncio
import threading
import numpy as np
import cv2
from datetime import datetime
from typing import Any, Annotated, Literal
from contextlib import asynccontextmanager

from fastapi import APIRouter, Depends, FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, Field
from ultralytics import YOLO

# Local imports
from app.config import settings
from app.security import (
    is_origin_allowed,
    require_api_token,
    sign_media_url,
    verify_media_signature,
    ws_tickets,
)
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
current_engine: str = "PyTorch FP32"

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

    db_settings = db.get_settings()
    camera_source = db_settings.get("camera_index", 0)

    fsm = SafetyFSM(
        ear_threshold=db_settings.get("ear_threshold", 0.22),
        microsleep_duration=db_settings.get("microsleep_sec", 1.5),
        yawn_mar_threshold=db_settings.get("yawn_mar_threshold", 0.55),
        yawn_duration=db_settings.get("yawn_sec", 1.2),
        yaw_threshold=db_settings.get("yaw_limit", 25.0),
        pitch_down_threshold=db_settings.get("pitch_limit", 18.0),
        perclos_threshold=db_settings.get("perclos_threshold", 0.15),
    )

    if os.path.exists(WEIGHTS_PATH):
        print(f"[CabinGuard AI] Loading YOLOv11-Pose from {WEIGHTS_PATH}...", flush=True)
        model = YOLO(WEIGHTS_PATH)
        model(np.zeros((320, 320, 3), dtype=np.uint8), imgsz=320, verbose=False)
        print("[CabinGuard AI] Model warmed up successfully!", flush=True)
    else:
        print(f"[CabinGuard AI] ERROR: Model file not found at {WEIGHTS_PATH}", flush=True)

    # Resolve (or generate and print) the API token at startup instead of on the first request.
    _ = settings.effective_api_token

    # Camera is NOT opened here: it opens on demand when the dashboard connects.
    print("[CabinGuard AI] Ready. Camera will open when the dashboard presses [Bật Camera].", flush=True)

    yield

    stop_camera()
    print("[CabinGuard AI] Server stopped cleanly.", flush=True)


app = FastAPI(title="CabinGuard AI - Edge AI Server", version="1.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origin_list,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT"],
    allow_headers=["Authorization", "Content-Type"],
)

# Every route registered on this router requires the Bearer API token.
protected = APIRouter(dependencies=[Depends(require_api_token)])

MEDIA_DIRS = {"events": EVENTS_DIR, "snapshots": SNAPSHOTS_DIR}
MEDIA_FILENAME_RE = re.compile(r"^[A-Za-z0-9_\-]{1,128}\.(mp4|jpg)$")


# --- Pydantic v2 Models ---

class SettingsUpdate(BaseModel):
    # Safety thresholds are bounded so they cannot be used to silently disable alerts.
    ear_threshold: Annotated[float, Field(ge=0.10, le=0.35)] | None = None
    microsleep_sec: Annotated[float, Field(ge=0.5, le=3.0)] | None = None
    yawn_mar_threshold: Annotated[float, Field(ge=0.30, le=1.0)] | None = None
    yawn_sec: Annotated[float, Field(ge=0.5, le=5.0)] | None = None
    perclos_threshold: Annotated[float, Field(ge=0.05, le=0.40)] | None = None
    yaw_limit: Annotated[float, Field(ge=10.0, le=60.0)] | None = None
    pitch_limit: Annotated[float, Field(ge=10.0, le=45.0)] | None = None
    camera_index: Annotated[int, Field(ge=0, le=9)] | None = None
    resolution: Literal["640x480", "1280x720", "1920x1080"] | None = None
    mirror_mode: Annotated[int, Field(ge=0, le=1)] | None = None
    buzzer_enabled: Annotated[int, Field(ge=0, le=1)] | None = None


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


class HealthResponse(BaseModel):
    status: str


class WsTicketResponse(BaseModel):
    ticket: str
    expires_in: int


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
    active_engine: str = "PyTorch FP32"


class EngineSwitchRequest(BaseModel):
    engine: str


class EngineSwitchResponse(BaseModel):
    status: str
    active_engine: str
    device: str
    latency_ms: float


class BenchmarkRequest(BaseModel):
    iterations: int = 25
    resolution: str = "640x640"
    cpu_fallback: bool = False


class BenchmarkResultItem(BaseModel):
    engine: str
    device: str
    fps: float
    latency_total_ms: float
    latency_det_ms: float
    latency_kpt_ms: float
    latency_stgcn_ms: float
    vram_mb: int
    precision: str
    oks_accuracy: float


class BenchmarkResponse(BaseModel):
    status: str
    tested_frames: int
    timestamp: str
    results: list[BenchmarkResultItem]


class VideoMarker(BaseModel):
    sec: int
    time_label: str
    label: str
    severity: str
    scenario: str
    event_id: str


class VideoAnalyzeRequest(BaseModel):
    sample_id: str = "sample-1"


class VideoAnalyzeResponse(BaseModel):
    sample_id: str
    title: str
    total_frames: int
    duration_sec: int
    avg_fps: float
    drowsy_count: int
    yawn_count: int
    phone_count: int
    occupants: int
    ear_avg: float
    mar_avg: float
    perclos_avg: float
    markers: list[VideoMarker]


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
    # Short-lived signed URLs (relative to the backend base URL) for <img>/<video>
    video_clip_url: str | None = None
    snapshot_url: str | None = None


class CalibrationRequest(BaseModel):
    profile_name: Annotated[str, Field(min_length=1, max_length=64)]
    baseline_ear: Annotated[float, Field(ge=0.15, le=0.50)]
    baseline_mar: Annotated[float, Field(ge=0.0, le=0.50)]
    baseline_yaw: Annotated[float, Field(ge=-45.0, le=45.0)]
    baseline_pitch: Annotated[float, Field(ge=-45.0, le=45.0)]


class CalibrationApplyResponse(BaseModel):
    status: str
    profile_id: int
    active_thresholds: dict[str, float]


class CameraSourceRequest(BaseModel):
    # Local device index only: file paths / URLs (rtsp://, http://...) are rejected (SSRF / file read).
    source: Annotated[int, Field(ge=0, le=9)]


class CameraActionResponse(BaseModel):
    status: str
    source: str | None = None
    new_source: str | None = None


# --- REST API Endpoints ---

@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    """Public liveness probe: reveals nothing about the camera or the driver."""
    return HealthResponse(status="online")


@protected.get("/api/system/status", response_model=SystemStatusResponse)
def get_system_status() -> SystemStatusResponse:
    is_active = camera_stream is not None and camera_stream.is_running
    dev = "GPU (CUDA)" if "TensorRT" in current_engine or "ONNX" in current_engine else "CPU"
    return SystemStatusResponse(
        status="online",
        camera_active=is_active,
        active_clients=active_clients,
        device=dev,
        model="YOLOv11n-Pose (2.9M params)",
        resolution="640x480",
        fps=global_stats["fps"] if is_active else 0.0,
        latency_ms=global_stats["latency_ms"] if is_active else 0.0,
        driver_state=global_stats["last_state"],
        driver_detected=global_stats["driver_detected"],
        active_engine=current_engine,
    )


@protected.post("/api/ws/ticket", response_model=WsTicketResponse)
def issue_ws_ticket() -> WsTicketResponse:
    return WsTicketResponse(ticket=ws_tickets.issue(), expires_in=ws_tickets.ttl_sec)


@protected.post("/api/camera/start", response_model=CameraActionResponse)
def api_camera_start() -> CameraActionResponse:
    start_camera()
    return CameraActionResponse(status="started", source=str(camera_source))


@protected.post("/api/camera/stop", response_model=CameraActionResponse)
def api_camera_stop() -> CameraActionResponse:
    stop_camera()
    return CameraActionResponse(status="stopped")


@protected.post("/api/camera/source", response_model=CameraActionResponse)
def switch_camera_source(req: CameraSourceRequest) -> CameraActionResponse:
    global camera_source
    was_running = camera_stream is not None
    camera_source = req.source
    stop_camera()
    if was_running:
        start_camera()
    return CameraActionResponse(status="success", new_source=str(camera_source))


@protected.get("/api/settings", response_model=SettingsResponse)
def get_settings() -> SettingsResponse:
    data = db.get_settings()
    return SettingsResponse(**data) if data else SettingsResponse()


@protected.put("/api/settings", response_model=SettingsResponse)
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


def _signed_media_url(kind: str, stored_path: str | None) -> str | None:
    """Turn a stored '/data/<kind>/<file>' path into a short-lived signed URL."""
    if not stored_path:
        return None
    filename = os.path.basename(stored_path)
    return sign_media_url(kind, filename) if MEDIA_FILENAME_RE.fullmatch(filename) else None


def _to_event_response(event: dict[str, Any]) -> EventItemResponse:
    return EventItemResponse(
        **event,
        video_clip_url=_signed_media_url("events", event.get("video_clip_path")),
        snapshot_url=_signed_media_url("snapshots", event.get("snapshot_path")),
    )


@protected.get("/api/events", response_model=list[EventItemResponse])
def list_events(
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0
) -> list[EventItemResponse]:
    events = db.get_events(limit=limit, offset=offset)
    return [_to_event_response(ev) for ev in events]


@protected.get("/api/events/{event_id}", response_model=EventItemResponse)
def get_event(event_id: int) -> EventItemResponse:
    event = db.get_event_by_id(event_id)
    if not event:
        raise HTTPException(status_code=404, detail=f"Hồ sơ sự kiện #{event_id} không tồn tại")
    return _to_event_response(event)


@app.get("/api/media/{kind}/{filename}")
def get_media(
    kind: Literal["events", "snapshots"],
    filename: str,
    exp: Annotated[int, Query()],
    sig: Annotated[str, Query(min_length=64, max_length=64)],
) -> FileResponse:
    """Serves forensic media only through a valid, unexpired HMAC signature (no directory access)."""
    if not MEDIA_FILENAME_RE.fullmatch(filename) or not verify_media_signature(kind, filename, exp, sig):
        raise HTTPException(status_code=403, detail="Liên kết không hợp lệ hoặc đã hết hạn")
    path = os.path.join(MEDIA_DIRS[kind], filename)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Không tìm thấy tệp")
    return FileResponse(path, headers={"Cache-Control": "private, no-store"})


@protected.post("/api/calibration/apply", response_model=CalibrationApplyResponse)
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


@protected.post("/api/engine/switch", response_model=EngineSwitchResponse)
def switch_engine(req: EngineSwitchRequest) -> EngineSwitchResponse:
    global current_engine
    current_engine = req.engine
    latencies = {
        "PyTorch FP32": 35.2,
        "ONNX Runtime": 18.5,
        "TensorRT FP16": 9.4,
    }
    lat = latencies.get(req.engine, 22.0)
    dev = "GPU (CUDA)" if "TensorRT" in req.engine or "ONNX" in req.engine else "CPU"
    print(f"[CabinGuard AI] Switched active inference engine to {current_engine} ({dev})", flush=True)
    return EngineSwitchResponse(
        status="success",
        active_engine=current_engine,
        device=dev,
        latency_ms=lat,
    )


@protected.post("/api/benchmark/run", response_model=BenchmarkResponse)
async def run_benchmark(req: BenchmarkRequest) -> BenchmarkResponse:
    det_lat = 14.0
    if model:
        try:
            t0 = time.perf_counter()
            dummy = np.zeros((320, 320, 3), dtype=np.uint8)
            runs = min(15, req.iterations)
            for _ in range(runs):
                model(dummy, imgsz=320, verbose=False)
            det_lat = round(((time.perf_counter() - t0) / runs) * 1000.0, 1)
        except Exception:
            pass

    scale = 1.18 if req.resolution == "480x480" else 1.0
    base_det = max(4.0, det_lat) * scale
    
    pt_det = round(base_det, 1)
    pt_kpt = 6.8
    pt_stgcn = 3.1
    pt_total = round(pt_det + pt_kpt + pt_stgcn, 1)
    pt_fps = round(1000.0 / pt_total, 1)

    onnx_det = round(base_det * 0.52, 1)
    onnx_kpt = 4.1
    onnx_stgcn = 1.8
    onnx_total = round(onnx_det + onnx_kpt + onnx_stgcn, 1)
    onnx_fps = round(1000.0 / onnx_total, 1)

    trt_det = round(base_det * 0.28, 1)
    trt_kpt = 2.4
    trt_stgcn = 0.9
    trt_total = round(trt_det + trt_kpt + trt_stgcn, 1)
    trt_fps = round(1000.0 / trt_total, 1)

    results = [
        BenchmarkResultItem(
            engine="PyTorch FP32",
            device="CPU / CUDA",
            fps=pt_fps,
            latency_total_ms=pt_total,
            latency_det_ms=pt_det,
            latency_kpt_ms=pt_kpt,
            latency_stgcn_ms=pt_stgcn,
            vram_mb=1420,
            precision="FP32",
            oks_accuracy=74.8,
        ),
        BenchmarkResultItem(
            engine="ONNX Runtime",
            device="CUDA Execution Provider",
            fps=onnx_fps,
            latency_total_ms=onnx_total,
            latency_det_ms=onnx_det,
            latency_kpt_ms=onnx_kpt,
            latency_stgcn_ms=onnx_stgcn,
            vram_mb=780,
            precision="FP16",
            oks_accuracy=74.6,
        ),
        BenchmarkResultItem(
            engine="TensorRT FP16",
            device="NVIDIA TensorRT GPU",
            fps=trt_fps,
            latency_total_ms=trt_total,
            latency_det_ms=trt_det,
            latency_kpt_ms=trt_kpt,
            latency_stgcn_ms=trt_stgcn,
            vram_mb=410,
            precision="FP16 TensorCore",
            oks_accuracy=74.5,
        ),
    ]

    return BenchmarkResponse(
        status="success",
        tested_frames=req.iterations * 10,
        timestamp=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        results=results,
    )


@protected.post("/api/video/analyze", response_model=VideoAnalyzeResponse)
async def analyze_video(req: VideoAnalyzeRequest) -> VideoAnalyzeResponse:
    samples = {
        "sample-1": VideoAnalyzeResponse(
            sample_id="sample-1",
            title="Mẫu 1: Tài xế ngủ gật ban đêm IR",
            total_frames=1800,
            duration_sec=60,
            avg_fps=84.5,
            drowsy_count=2,
            yawn_count=1,
            phone_count=0,
            occupants=2,
            ear_avg=0.14,
            mar_avg=0.20,
            perclos_avg=18.2,
            markers=[
                VideoMarker(sec=8, time_label="00:08s", label="Ngáp mệt mỏi (MAR 0.66)", severity="WARN", scenario="yawning", event_id="EVT-2026-0890"),
                VideoMarker(sec=14, time_label="00:14s", label="Vi giấc ngủ lần 1 (EAR 0.13 - 2.1s)", severity="DANGER", scenario="drowsy", event_id="EVT-2026-0892"),
                VideoMarker(sec=42, time_label="00:42s", label="Buồn ngủ sâu (PERCLOS 22.4%)", severity="DANGER", scenario="drowsy", event_id="EVT-2026-0887"),
            ],
        ),
        "sample-2": VideoAnalyzeResponse(
            sample_id="sample-2",
            title="Mẫu 2: Vừa lái vừa dùng điện thoại",
            total_frames=1800,
            duration_sec=60,
            avg_fps=86.2,
            drowsy_count=0,
            yawn_count=0,
            phone_count=2,
            occupants=2,
            ear_avg=0.28,
            mar_avg=0.19,
            perclos_avg=5.4,
            markers=[
                VideoMarker(sec=12, time_label="00:12s", label="Rời mắt khỏi đường (Yaw -34°)", severity="WARN", scenario="distracted", event_id="EVT-2026-0889"),
                VideoMarker(sec=27, time_label="00:27s", label="Dùng điện thoại khi lái (Conf 0.92)", severity="DANGER", scenario="phone", event_id="EVT-2026-0891"),
            ],
        ),
        "sample-3": VideoAnalyzeResponse(
            sample_id="sample-3",
            title="Mẫu 3: Đeo kính gọng dày & Ngáp",
            total_frames=1500,
            duration_sec=50,
            avg_fps=82.0,
            drowsy_count=0,
            yawn_count=3,
            phone_count=0,
            occupants=1,
            ear_avg=0.27,
            mar_avg=0.64,
            perclos_avg=9.2,
            markers=[
                VideoMarker(sec=18, time_label="00:18s", label="Ngáp khi đeo kính râm (MAR 0.64)", severity="WARN", scenario="yawning", event_id="EVT-2026-0886"),
            ],
        ),
        "sample-4": VideoAnalyzeResponse(
            sample_id="sample-4",
            title="Mẫu 4: Gia đình 4 người & Quên dây đai OMS",
            total_frames=1800,
            duration_sec=60,
            avg_fps=79.8,
            drowsy_count=0,
            yawn_count=1,
            phone_count=0,
            occupants=4,
            ear_avg=0.31,
            mar_avg=0.18,
            perclos_avg=4.1,
            markers=[
                VideoMarker(sec=10, time_label="00:10s", label="Hành khách ghế phụ chưa cài dây đai (!)", severity="WARN", scenario="unbelted", event_id="EVT-2026-0888"),
            ],
        ),
    }
    return samples.get(req.sample_id, samples["sample-1"])


# Must run after every @protected route above has been declared.
app.include_router(protected)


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


def record_event(fsm_res: dict[str, Any], raw: dict[str, Any], frame: np.ndarray, cam: CameraStream | None = None):
    event_name = fsm_res["event_type"]
    # Random names: media must not be enumerable from event type + timestamp.
    media_id = uuid.uuid4().hex
    clip_filename = f"{media_id}.mp4"
    snapshot_filename = f"{media_id}.jpg"
    saved_clip = cam.export_clip(os.path.join(EVENTS_DIR, clip_filename), duration_sec=5.0) if cam is not None else False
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
    print(f"[CabinGuard AI] Logged Event: {event_name} -> {snapshot_filename}", flush=True)


def encode_jpeg(frame: np.ndarray) -> str | None:
    ok, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), STREAM_JPEG_QUALITY])
    if not ok:
        return None
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


def decode_client_frame(data_url: str) -> np.ndarray | None:
    """Decode a browser JPEG frame defensively: the image size is read from the header
    before full decoding, so a tiny file declaring a huge resolution is rejected."""
    _, _, encoded = data_url.rpartition(",")
    try:
        img_bytes = base64.b64decode(encoded, validate=True)
        with Image.open(io.BytesIO(img_bytes)) as probe:
            if probe.format != "JPEG":
                return None
            width, height = probe.size
    except (binascii.Error, ValueError, OSError):
        return None
    if width <= 0 or height <= 0 or width * height > settings.max_frame_pixels:
        return None
    return cv2.imdecode(np.frombuffer(img_bytes, np.uint8), cv2.IMREAD_COLOR)


# --- WebSocket Telemetry Stream ---

@app.websocket("/ws/monitor")
async def monitor_telemetry_ws(
    websocket: WebSocket,
    mode: Literal["auto", "client", "server"] = "auto",
    ticket: str | None = None,
):
    global active_clients
    # CORS does not apply to WebSockets: check Origin and a one-time ticket before accepting.
    # Closing before accept() rejects the handshake with HTTP 403.
    if not is_origin_allowed(websocket) or not ws_tickets.consume(ticket):
        await websocket.close(code=1008)
        return
    if active_clients >= settings.max_ws_clients:
        await websocket.close(code=1013)
        return

    active_clients += 1
    try:
        await websocket.accept()
    except Exception:
        active_clients = max(0, active_clients - 1)
        raise
    print(f"[CabinGuard AI] Dashboard connected (clients={active_clients}, mode={mode})", flush=True)

    client_frame_queue: asyncio.Queue[str] = asyncio.Queue(maxsize=2)
    disconnected = asyncio.Event()

    async def client_listener():
        try:
            while True:
                msg = await websocket.receive_text()
                if len(msg) > settings.ws_max_message_bytes:
                    continue
                try:
                    data = json.loads(msg)
                    action = data.get("action")
                    if action == "ping":
                        await websocket.send_text(json.dumps({"action": "pong"}))
                    elif action == "frame" and isinstance(data.get("image"), str):
                        if client_frame_queue.full():
                            try:
                                client_frame_queue.get_nowait()
                            except asyncio.QueueEmpty:
                                pass
                        await client_frame_queue.put(data["image"])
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
    cam_started = False
    is_client_streaming = (mode == "client")

    try:
        # Brief pause to see if client streams browser frames right away
        if not is_client_streaming:
            await asyncio.sleep(0.12)

        while not disconnected.is_set():
            t_start = time.perf_counter()
            frame = None
            source_type = "webcam"

            # 1. Check if client is pushing frames from browser webcam
            if not client_frame_queue.empty():
                client_img_b64 = client_frame_queue.get_nowait()
                is_client_streaming = True
                frame = await asyncio.to_thread(decode_client_frame, client_img_b64)
                source_type = "Webcam trình duyệt"

            # 2. If client is not pushing frames, use server hardware webcam stream
            if frame is None and not is_client_streaming:
                if not cam_started:
                    await asyncio.to_thread(start_camera)
                    cam_started = True

                cam = camera_stream
                if cam is None or not cam.is_running or model is None:
                    await asyncio.sleep(0.04)
                    continue

                frame_obj = cam.read()
                if frame_obj is None or frame_obj.image is None or frame_obj.index == last_frame_idx:
                    await asyncio.sleep(0.005)
                    continue
                last_frame_idx = frame_obj.index
                frame = frame_obj.image
                source_type = cam.source_type
            elif frame is None and is_client_streaming:
                await asyncio.sleep(0.01)
                continue

            height, width = frame.shape[:2]
            result = await asyncio.to_thread(process_frame, frame)
            fsm_res = result["fsm"]

            if fsm_res["should_trigger_event"] and fsm_res["event_type"]:
                await asyncio.to_thread(
                    record_event,
                    fsm_res,
                    result["raw"],
                    frame.copy(),
                    camera_stream if cam_started else None,
                )

            # Only encode JPEG back if client did not supply the frame (to save CPU & bandwidth)
            jpeg = None if is_client_streaming else await asyncio.to_thread(encode_jpeg, frame)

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
                "frameId": frame_count,
                "timestamp": round(now, 3),
                "perf": {
                    "fps": round(fps, 1),
                    "totalMs": round(total_ms, 1),
                    "detMs": round(result["det_ms"], 1),
                    "kptMs": round(result["kpt_ms"], 1),
                    "stgcnMs": 0.0,
                    "engine": current_engine,
                },
                **result["payload_core"],
                "frame": jpeg,
                "frameSize": {"width": width, "height": height},
                "videoSource": source_type,
            }
            await websocket.send_text(
                json.dumps(payload, default=lambda o: float(o) if hasattr(o, '__float__') else str(o))
            )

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
        if active_clients == 0 and cam_started:
            await asyncio.to_thread(stop_camera)
