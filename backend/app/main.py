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
import sys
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
from collections.abc import Callable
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
from app.core.calibration import (
    CalibrationError,
    CalibrationResult,
    CalibrationSample,
    compute_calibration,
    personal_ear_threshold,
)
from app.core.camera import CameraHealthMonitor, CameraStream, JpegRingBuffer
from app.core.pipeline import PipelineSession, SharedCameraPipeline, state_payload
from app.cv.phone import YoloPhoneDetector, load_phone_detector
from app.core.recorder import ClipJob, ClipRecorder
from app.core.retention import run_retention
from app.database import DatabaseManager, utc_now

# A Windows console redirected to a file defaults to cp1252, where any Vietnamese log line raises
# UnicodeEncodeError and kills the server: force UTF-8 output.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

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
# While the camera is faulty, status updates are pushed at this rate
FAULT_REPORT_INTERVAL_SEC = 0.2
# While the operator has stopped the server camera, viewers are reminded at this rate
CAMERA_STOPPED_REPORT_INTERVAL_SEC = 1.0

# Settings column -> SafetyFSM attribute
FSM_SETTING_MAP = {
    "ear_threshold": "ear_threshold",
    "microsleep_sec": "microsleep_duration",
    "yawn_mar_threshold": "yawn_mar_threshold",
    "yawn_sec": "yawn_duration",
    "perclos_threshold": "perclos_threshold",
    "yaw_limit": "yaw_threshold",
    "pitch_limit": "pitch_down_threshold",
}

# Global State Singletons
db = DatabaseManager()
camera_stream: CameraStream | None = None
camera_source: int = 0
camera_lock = threading.Lock()
active_clients = 0
# Connections currently watching the server camera (browser-webcam connections are not counted):
# the physical camera is released as soon as this drops to 0.
camera_viewers = 0
model: YOLO | None = None
model_lock = threading.Lock()
# COCO detector that confirms phone use (None = phone events disabled rather than guessed)
phone_detector: YoloPhoneDetector | None = None
current_engine: str = "PyTorch FP32"
# Thresholds applied to every pipeline session (new and running)
fsm_thresholds: dict[str, float] = {}
# Camera mounting offset (yaw0, pitch0) from the active driver calibration
pose_zeros: tuple[float, float] = (0.0, 0.0)
# Live calibration: the driver looks ahead this long while samples are collected
CALIBRATION_SECONDS = 5.0
sessions_lock = threading.Lock()
live_sessions: set[PipelineSession] = set()
shared_camera_pipeline: SharedCameraPipeline | None = None
clip_recorder: ClipRecorder | None = None
# Deferred jobs (event telemetry written after the post-roll); cancelled on shutdown
pending_timers: set[threading.Timer] = set()
pending_timers_lock = threading.Lock()

# Performance metrics
global_stats = {
    "fps": 0.0,
    "latency_ms": 0.0,
    "last_state": "SAFE",
    "driver_detected": False,
}


def new_session() -> PipelineSession:
    session = PipelineSession(
        model, model_lock, dict(fsm_thresholds), pose_zeros, settings.driver_roi_rect,
        phone_detector=phone_detector,
    )
    with sessions_lock:
        live_sessions.add(session)
    return session


def drop_session(session: PipelineSession):
    with sessions_lock:
        live_sessions.discard(session)


def apply_fsm_thresholds(updates: dict[str, float]):
    fsm_thresholds.update(updates)
    with sessions_lock:
        sessions = list(live_sessions)
    for session in sessions:
        session.apply_thresholds(updates)


def apply_pose_zeros(zeros: tuple[float, float]):
    global pose_zeros
    pose_zeros = zeros
    with sessions_lock:
        sessions = list(live_sessions)
    for session in sessions:
        session.apply_pose_zeros(zeros)


def activate_calibration(
    profile_name: str, ear_baseline: float, mar_baseline: float, yaw_zero: float, pitch_zero: float
) -> tuple[int, float]:
    """Stores the profile as active, persists the personal EAR threshold and applies everything live."""
    profile_id = db.save_calibration_profile(
        name=profile_name, ear=ear_baseline, mar=mar_baseline, yaw=yaw_zero, pitch=pitch_zero, set_active=True
    )
    ear_threshold = personal_ear_threshold(ear_baseline)
    db.update_settings({"ear_threshold": ear_threshold})
    apply_fsm_thresholds({"ear_threshold": ear_threshold})
    apply_pose_zeros((yaw_zero, pitch_zero))
    return profile_id, ear_threshold


def get_shared_camera_pipeline() -> SharedCameraPipeline:
    global shared_camera_pipeline
    with sessions_lock:
        if shared_camera_pipeline is None:
            session = PipelineSession(
        model, model_lock, dict(fsm_thresholds), pose_zeros, settings.driver_roi_rect,
        phone_detector=phone_detector,
    )
            live_sessions.add(session)
            shared_camera_pipeline = SharedCameraPipeline(session)
        return shared_camera_pipeline


# --- Camera lifecycle helpers (on-demand open / release) ---

def start_camera() -> CameraStream:
    """Open the webcam if it is not already running."""
    global camera_stream
    with camera_lock:
        if camera_stream is None or not camera_stream.is_running:
            print(f"[CabinGuard AI] Opening camera source {camera_source}...", flush=True)
            camera_stream = CameraStream(
                src=camera_source,
                target_width=640,
                target_height=480,
                fps=30,
                evidence_seconds=settings.clip_pre_sec + settings.clip_post_sec + 2.0,
                allow_synthetic=settings.demo_mode,
            )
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


async def retention_loop():
    max_bytes = settings.max_media_mb * 1024 * 1024
    while True:
        try:
            report = await asyncio.to_thread(
                run_retention, db, MEDIA_DIRS, settings.data_retention_days, max_bytes
            )
            if report.events_deleted_files or report.quota_deleted_files:
                print(f"[CabinGuard AI] Retention: {report}", flush=True)
        except Exception as e:
            print(f"[CabinGuard AI] Retention failed: {e}", flush=True)
        await asyncio.sleep(settings.retention_interval_sec)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global model, camera_source, clip_recorder, shared_camera_pipeline, pose_zeros, phone_detector
    print("[CabinGuard AI] Initializing Edge AI Server...", flush=True)
    if settings.demo_mode:
        print("[CabinGuard AI] DEMO_MODE is ON: simulated features enabled - NOT for real monitoring.", flush=True)

    db_settings = db.get_settings()
    camera_source = db_settings.get("camera_index", 0)
    fsm_thresholds.clear()
    fsm_thresholds.update({
        attr: db_settings[column] for column, attr in FSM_SETTING_MAP.items() if db_settings.get(column) is not None
    })
    active_profile = db.get_active_calibration()
    pose_zeros = (
        (float(active_profile["baseline_yaw"]), float(active_profile["baseline_pitch"])) if active_profile else (0.0, 0.0)
    )

    if os.path.exists(WEIGHTS_PATH):
        print(f"[CabinGuard AI] Loading YOLOv11-Pose from {WEIGHTS_PATH}...", flush=True)
        model = YOLO(WEIGHTS_PATH)
        model(np.zeros((320, 320, 3), dtype=np.uint8), imgsz=320, verbose=False)
        print("[CabinGuard AI] Model warmed up successfully!", flush=True)
        phone_detector = load_phone_detector(threading.Lock())
    else:
        print(f"[CabinGuard AI] ERROR: Model file not found at {WEIGHTS_PATH}", flush=True)

    # Resolve (or generate and print) the API token at startup instead of on the first request.
    _ = settings.effective_api_token

    clip_recorder = ClipRecorder(pre_sec=settings.clip_pre_sec, post_sec=settings.clip_post_sec)
    retention_task = asyncio.create_task(retention_loop())

    # Camera is NOT opened here: it opens on demand when the dashboard connects.
    print("[CabinGuard AI] Ready. Camera opens when a dashboard starts monitoring.", flush=True)

    yield

    retention_task.cancel()
    with pending_timers_lock:
        for timer in pending_timers:
            timer.cancel()
        pending_timers.clear()
    stop_camera()
    clip_recorder.stop()
    with sessions_lock:
        live_sessions.clear()
        shared_camera_pipeline = None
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


def require_demo_mode() -> None:
    """Simulated features (canned results) must never be served when monitoring for real."""
    if not settings.demo_mode:
        raise HTTPException(status_code=404, detail="Tính năng mô phỏng chỉ khả dụng khi bật DEMO_MODE")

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
    demo_mode: bool = False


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
    # Episode end; None while the condition is still ongoing
    ended_at: str | None = None
    duration_sec: float | None = None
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
    yaw_zero: float = 0.0
    pitch_zero: float = 0.0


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
        demo_mode=settings.demo_mode,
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
    # The monitored episode (if any) ends with the camera; viewers are told the camera is off.
    reset_shared_camera_pipeline()
    return CameraActionResponse(status="stopped")


def switch_camera(source: int):
    """Switches the server camera, persists the choice and restarts capture if it was running."""
    global camera_source
    was_running = camera_stream is not None
    camera_source = source
    db.update_settings({"camera_index": source})
    stop_camera()
    # A different camera means a different scene: start the FSM / episodes from scratch
    reset_shared_camera_pipeline()
    if was_running:
        start_camera()


@protected.post("/api/camera/source", response_model=CameraActionResponse)
def switch_camera_source(req: CameraSourceRequest) -> CameraActionResponse:
    switch_camera(req.source)
    return CameraActionResponse(status="success", new_source=str(camera_source))


@protected.get("/api/settings", response_model=SettingsResponse)
def get_settings() -> SettingsResponse:
    data = db.get_settings()
    return SettingsResponse(**data) if data else SettingsResponse()


@protected.put("/api/settings", response_model=SettingsResponse)
def update_settings(payload: SettingsUpdate) -> SettingsResponse:
    updates = payload.model_dump(exclude_unset=True)
    updated = db.update_settings(updates)
    apply_fsm_thresholds({attr: updates[key] for key, attr in FSM_SETTING_MAP.items() if key in updates})
    if "camera_index" in updates and updates["camera_index"] != camera_source:
        switch_camera(updates["camera_index"])
        updated = db.get_settings()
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
    profile_id, ear_threshold = activate_calibration(
        req.profile_name, req.baseline_ear, req.baseline_mar, req.baseline_yaw, req.baseline_pitch
    )
    return CalibrationApplyResponse(
        status="success",
        profile_id=profile_id,
        active_thresholds={"ear_threshold": ear_threshold},
        yaw_zero=req.baseline_yaw,
        pitch_zero=req.baseline_pitch,
    )


@protected.post("/api/engine/switch", response_model=EngineSwitchResponse, dependencies=[Depends(require_demo_mode)])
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


@protected.post("/api/benchmark/run", response_model=BenchmarkResponse, dependencies=[Depends(require_demo_mode)])
async def run_benchmark(req: BenchmarkRequest) -> BenchmarkResponse:
    if active_clients > 0:
        raise HTTPException(status_code=409, detail="Không chạy benchmark khi đang giám sát")

    def measure_detection_ms() -> float:
        dummy = np.zeros((320, 320, 3), dtype=np.uint8)
        runs = max(1, min(15, req.iterations))
        t0 = time.perf_counter()
        for _ in range(runs):
            with model_lock:
                model(dummy, imgsz=320, verbose=False)
        return round(((time.perf_counter() - t0) / runs) * 1000.0, 1)

    det_lat = 14.0
    if model:
        try:
            det_lat = await asyncio.to_thread(measure_detection_ms)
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


@protected.post("/api/video/analyze", response_model=VideoAnalyzeResponse, dependencies=[Depends(require_demo_mode)])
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


# --- Event recording: one DB event per FSM episode, evidence clip encoded in the background ---

def _event_metrics(raw: dict[str, Any] | None, ear_threshold: float) -> dict[str, Any]:
    if not raw:
        return {"ear_threshold": ear_threshold}
    return {
        # Threshold in force when the event happened: the event page draws it on the EAR curve
        "ear_threshold": ear_threshold,
        "ear": round(raw["ear"], 3), "mar": round(raw["mar"], 3), "perclos": round(raw["perclos"], 3),
        "yaw": round(raw["yaw"], 1), "pitch": round(raw["pitch"], 1), "roll": round(raw["roll"], 1),
        "occupants_count": raw["occupants"], "phone_detected": raw["phone"],
    }


def _open_event(
    session: PipelineSession,
    fsm_res: dict[str, Any],
    raw: dict[str, Any] | None,
    frame: np.ndarray | None,
    evidence: JpegRingBuffer | None,
    event_time: float,
):
    # Random names: media must not be enumerable from event type + timestamp.
    media_id = uuid.uuid4().hex
    snapshot_path = None
    if frame is not None and cv2.imwrite(os.path.join(SNAPSHOTS_DIR, f"{media_id}.jpg"), frame):
        snapshot_path = f"/data/snapshots/{media_id}.jpg"

    event_id = db.log_safety_event(
        event_type=fsm_res["event_type"],
        severity=fsm_res["severity"],
        reason=fsm_res["reason"],
        metrics=_event_metrics(raw, session.fsm.ear_threshold),
        video_clip_path=None,
        snapshot_path=snapshot_path,
    )
    session.open_event_id = event_id

    if evidence is not None and clip_recorder is not None:
        clip_filename = f"{media_id}.mp4"

        def on_clip_done(eid: int, path: str | None):
            if path:
                db.set_event_clip(eid, f"/data/events/{clip_filename}")

        clip_recorder.schedule(ClipJob(
            event_id=event_id,
            buffer=evidence,
            event_time=event_time,
            output_path=os.path.join(EVENTS_DIR, clip_filename),
            on_done=on_clip_done,
        ))
    _schedule_after(settings.clip_post_sec, _store_event_telemetry, event_id, session, event_time)
    print(f"[CabinGuard AI] Event #{event_id} {fsm_res['event_type']} opened", flush=True)


def _store_event_telemetry(event_id: int, session: PipelineSession, event_time: float):
    """Runs once the post-roll is over: persists the curve from -pre to +post seconds around the event."""
    samples = session.telemetry.window(event_time - settings.clip_pre_sec, event_time + settings.clip_post_sec)
    db.add_telemetry_series(event_id, [
        {"t_offset_ms": int(round((s.t - event_time) * 1000)), "ear": s.ear, "mar": s.mar, "yaw": s.yaw, "pitch": s.pitch}
        for s in samples
    ])


def _schedule_after(delay_sec: float, fn: Callable[..., None], *args: Any):
    def run():
        with pending_timers_lock:
            pending_timers.discard(timer)
        try:
            fn(*args)
        except Exception as e:
            print(f"[CabinGuard AI] Deferred task {fn.__name__} failed: {e}", flush=True)

    timer = threading.Timer(delay_sec, run)
    timer.daemon = True
    with pending_timers_lock:
        pending_timers.add(timer)
    timer.start()


def handle_fsm_events(
    session: PipelineSession,
    fsm_res: dict[str, Any],
    raw: dict[str, Any] | None,
    frame: np.ndarray | None,
    evidence: JpegRingBuffer | None,
    event_time: float,
):
    """Closes the finished episode's event and opens a new one when the FSM starts an episode."""
    with session.lock:
        if fsm_res["episode_closed"] and session.open_event_id is not None:
            db.close_event(session.open_event_id, utc_now())
            session.open_event_id = None
        if fsm_res["should_trigger_event"] and fsm_res["event_type"]:
            _open_event(session, fsm_res, raw, frame, evidence, event_time)


def close_session_event(session: PipelineSession):
    with session.lock:
        if session.open_event_id is not None:
            db.close_event(session.open_event_id, utc_now())
            session.open_event_id = None


def reset_shared_camera_pipeline():
    """Last server-camera viewer left: close its open episode and start fresh next time."""
    global shared_camera_pipeline
    with sessions_lock:
        shared = shared_camera_pipeline
        shared_camera_pipeline = None
        if shared is not None:
            live_sessions.discard(shared.session)
    if shared is not None:
        close_session_event(shared.session)


def encode_jpeg(frame: np.ndarray) -> str | None:
    ok, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), STREAM_JPEG_QUALITY])
    if not ok:
        return None
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


def decode_client_jpeg(data_url: str) -> bytes | None:
    """Validate a browser JPEG frame defensively: the image size is read from the header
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
    return img_bytes


def decode_client_frame(data_url: str) -> np.ndarray | None:
    img_bytes = decode_client_jpeg(data_url)
    if img_bytes is None:
        return None
    return cv2.imdecode(np.frombuffer(img_bytes, np.uint8), cv2.IMREAD_COLOR)


def _json_default(o: Any) -> Any:
    return float(o) if hasattr(o, "__float__") else str(o)


# --- WebSocket Telemetry Stream ---

@app.websocket("/ws/monitor")
async def monitor_telemetry_ws(
    websocket: WebSocket,
    mode: Literal["auto", "client", "server"] = "auto",
    ticket: str | None = None,
):
    global active_clients, camera_viewers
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
    # The listener (pong) and the stream loop both write to this socket: concurrent sends on one
    # WebSocket can interleave or raise, so every send goes through this lock.
    send_lock = asyncio.Lock()

    async def send_json(message: dict[str, Any]):
        text = json.dumps(message, default=_json_default)
        async with send_lock:
            await websocket.send_text(text)

    # Live calibration requested by this dashboard: samples are taken from this connection's stream
    calibration: dict[str, Any] = {"deadline": None, "profile_name": "", "samples": []}

    async def finish_calibration(session: PipelineSession):
        samples: list[CalibrationSample] = calibration["samples"]
        name = calibration["profile_name"]
        calibration.update(deadline=None, samples=[])
        try:
            result: CalibrationResult = compute_calibration(samples, session.pose_zeros)
        except CalibrationError as e:
            await send_json({"type": "calibration", "status": "failed", "reason": str(e)})
            return
        profile_id, ear_threshold = await asyncio.to_thread(
            activate_calibration, name, result.ear_baseline, result.mar_baseline, result.yaw_zero, result.pitch_zero
        )
        await send_json({
            "type": "calibration",
            "status": "ok",
            "profileId": profile_id,
            "profileName": name,
            "earBaseline": result.ear_baseline,
            "earThreshold": ear_threshold,
            "yawZero": result.yaw_zero,
            "pitchZero": result.pitch_zero,
            "samplesUsed": result.samples_used,
        })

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
                        await send_json({"action": "pong"})
                    elif action == "calibrate" and calibration["deadline"] is None:
                        name = data.get("profile_name")
                        calibration["profile_name"] = (
                            name.strip()[:64] if isinstance(name, str) and name.strip() else "Tài xế"
                        )
                        calibration["samples"] = []
                        calibration["deadline"] = time.monotonic() + CALIBRATION_SECONDS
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

    evidence_seconds = settings.clip_pre_sec + settings.clip_post_sec + 2.0
    prev_time = time.time()
    frame_count = 0
    frame_seq = 0  # monotonically increasing id sent to the client
    fps = 0.0
    last_frame_idx = -1
    last_fault_report = 0.0
    last_stopped_report = 0.0
    cam_started = False

    def release_camera_viewer() -> bool:
        """Stops counting this connection as a camera viewer; True if it was the last one."""
        global camera_viewers
        nonlocal cam_started
        if not cam_started:
            return False
        cam_started = False
        camera_viewers = max(0, camera_viewers - 1)
        return camera_viewers == 0
    is_client_streaming = (mode == "client")
    client_session: PipelineSession | None = None
    client_evidence = JpegRingBuffer(max_seconds=evidence_seconds)
    client_health = CameraHealthMonitor()

    try:
        if model is None:
            await send_json({
                "type": "error", "code": "MODEL_NOT_LOADED",
                "message": "Máy chủ AI chưa nạp được mô hình nhận diện",
            })
            return

        # Brief pause to see if client streams browser frames right away
        if not is_client_streaming:
            await asyncio.sleep(0.12)

        while not disconnected.is_set():
            t_start = time.perf_counter()
            frame: np.ndarray | None = None
            jpeg_bytes: bytes | None = None
            frame_obj = None
            source_type = "webcam"

            # 1. Browser webcam: client pushes JPEG frames
            if not client_frame_queue.empty():
                is_client_streaming = True
                # Switched from the server camera to the browser webcam: release the device
                if release_camera_viewer():
                    reset_shared_camera_pipeline()
                    await asyncio.to_thread(stop_camera)
                jpeg_bytes = await asyncio.to_thread(decode_client_jpeg, client_frame_queue.get_nowait())
                if jpeg_bytes is not None:
                    frame = await asyncio.to_thread(
                        cv2.imdecode, np.frombuffer(jpeg_bytes, np.uint8), cv2.IMREAD_COLOR
                    )
                source_type = "Webcam trình duyệt"

            if is_client_streaming:
                if frame is None or jpeg_bytes is None:
                    await asyncio.sleep(0.01)
                    continue
                if client_session is None:
                    client_session = await asyncio.to_thread(new_session)
                session, evidence, fresh = client_session, client_evidence, True
                t_mono = time.monotonic()
                client_evidence.append_jpeg(t_mono, jpeg_bytes)
                client_health.update(frame, t_mono)
                health = client_health.status(t_mono)
            # 2. Server camera (shared by every viewer)
            else:
                if not cam_started:
                    cam_started = True
                    camera_viewers += 1
                    await asyncio.to_thread(start_camera)
                cam = camera_stream
                if cam is None or not cam.is_running:
                    # Stopped by the operator (POST /api/camera/stop): say so instead of going silent
                    if time.perf_counter() - last_stopped_report >= CAMERA_STOPPED_REPORT_INTERVAL_SEC:
                        last_stopped_report = time.perf_counter()
                        await send_json({
                            "frameId": frame_seq,
                            "timestamp": round(time.time(), 3),
                            "perf": {"fps": 0.0, "totalMs": 0.0, "detMs": 0.0, "kptMs": 0.0,
                                     "stgcnMs": 0.0, "engine": current_engine},
                            "state": {"level": "WARN", "code": "CAMERA_STOPPED",
                                      "bannerText": "Camera máy chủ đang tắt – KHÔNG giám sát tài xế"},
                            "frame": None,
                            "frameSize": None,
                            "videoSource": "webcam",
                            "cameraOk": False,
                        })
                    await asyncio.sleep(0.1)
                    continue
                shared = await asyncio.to_thread(get_shared_camera_pipeline)
                session, evidence, fresh = shared.session, cam.evidence, True
                health = cam.health_status()
                frame_obj = cam.read()
                if health.ok:
                    if frame_obj is None or frame_obj.image is None or frame_obj.index == last_frame_idx:
                        await asyncio.sleep(0.005)
                        continue
                    last_frame_idx = frame_obj.index
                    frame = frame_obj.image
                    source_type = cam.source_type
                else:
                    frame = frame_obj.image if frame_obj is not None else None

            # 3. Camera fault: monitoring is impossible -> raise it as a safety state, never hide it
            if not health.ok:
                if time.perf_counter() - last_fault_report < FAULT_REPORT_INTERVAL_SEC:
                    await asyncio.sleep(0.05)
                    continue
                last_fault_report = time.perf_counter()
                fsm_res = await asyncio.to_thread(session.report_camera_fault, health.reason or "Lỗi camera")
                raw = None
                payload_core: dict[str, Any] = {"state": state_payload(fsm_res)}
                det_ms = kpt_ms = 0.0
                driver_detected = False
            else:
                if is_client_streaming:
                    result = await asyncio.to_thread(session.process, frame)
                else:
                    result, fresh = await asyncio.to_thread(shared.process, frame_obj)
                fsm_res = result["fsm"]
                raw = result["raw"]
                payload_core = result["payload_core"]
                det_ms, kpt_ms = result["det_ms"], result["kpt_ms"]
                driver_detected = raw["driver"]

            calibration_progress: dict[str, Any] | None = None
            if calibration["deadline"] is not None:
                if fresh and raw is not None:
                    calibration["samples"].append(CalibrationSample(
                        face_detected=raw["face"], ear=raw["ear"], mar=raw["mar"], yaw=raw["yaw"], pitch=raw["pitch"],
                    ))
                remaining = calibration["deadline"] - time.monotonic()
                if remaining <= 0:
                    await finish_calibration(session)
                else:
                    calibration_progress = {
                        "status": "collecting",
                        "progress": round(1.0 - remaining / CALIBRATION_SECONDS, 2),
                        "remainingSec": round(remaining, 1),
                    }

            if fresh and (fsm_res["should_trigger_event"] or fsm_res["episode_closed"]):
                await asyncio.to_thread(
                    handle_fsm_events, session, fsm_res, raw, frame, evidence, session.clock()
                )

            # Only encode JPEG back if client did not supply the frame (to save CPU & bandwidth)
            jpeg = None if is_client_streaming or frame is None else await asyncio.to_thread(encode_jpeg, frame)

            frame_count += 1
            frame_seq += 1
            now = time.time()
            if now - prev_time >= 1.0:
                fps = frame_count / (now - prev_time)
                frame_count = 0
                prev_time = now

            total_ms = (time.perf_counter() - t_start) * 1000
            reported_fps = round(fps, 1) if health.ok else 0.0
            global_stats.update({
                "fps": reported_fps,
                "latency_ms": round(det_ms, 1),
                "last_state": fsm_res["state"],
                "driver_detected": driver_detected,
            })

            payload = {
                "frameId": frame_seq,
                "timestamp": round(now, 3),
                "perf": {
                    "fps": reported_fps,
                    "totalMs": round(total_ms, 1),
                    "detMs": round(det_ms, 1),
                    "kptMs": round(kpt_ms, 1),
                    "stgcnMs": 0.0,
                    "engine": current_engine,
                },
                **payload_core,
                "frame": jpeg,
                "frameSize": {"width": frame.shape[1], "height": frame.shape[0]} if frame is not None else None,
                "videoSource": source_type,
                "cameraOk": health.ok,
                "calibration": calibration_progress,
            }
            await send_json(payload)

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
        # Closing the open episode is a quick DB write done synchronously: an `await` here could be
        # interrupted if the connection task is being cancelled, leaving the event open forever.
        if client_session is not None:
            drop_session(client_session)
            close_session_event(client_session)
        if release_camera_viewer():
            reset_shared_camera_pipeline()
            await asyncio.to_thread(stop_camera)
