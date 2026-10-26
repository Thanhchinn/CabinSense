"""
CabinGuard AI - Main FastAPI Application Server
Provides:
- WebSocket /ws/monitor: Real-time ~30 FPS Telemetry Stream (DMS, OMS, Head Pose, Landmarks, FSM)
- REST API:
    * GET /health & GET /api/system/status
    * GET/PUT /api/settings
    * GET /api/events & GET /api/events/{id}
    * POST /api/calibration/apply
    * POST /api/camera/source
- Static File Serving for forensic clips (/events) and snapshots (/snapshots)
"""

import os
import sys
import time
import json
import asyncio
import numpy as np
import cv2
from datetime import datetime
from typing import Dict, Any, List, Optional
from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from ultralytics import YOLO

# Local imports
from app.core.camera import CameraStream
from app.core.fsm import SafetyFSM
from app.cv.dms import (
    FacialLandmarksSynthesizer,
    PerclosTracker,
    EmaFilter,
    calculate_ear,
    calculate_mar,
    solve_head_pose_pnp
)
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

# Global State Singletons
db = DatabaseManager()
camera_stream: Optional[CameraStream] = None
model: Optional[YOLO] = None
fsm: Optional[SafetyFSM] = None
landmarks_synth = FacialLandmarksSynthesizer()
perclos_tracker = PerclosTracker(window_seconds=60)
occupant_analyzer = OccupantAnalyzer(is_lhd=True)

# EMA Smoothers
ear_filter = EmaFilter(alpha=0.4)
mar_filter = EmaFilter(alpha=0.4)
yaw_filter = EmaFilter(alpha=0.35)
pitch_filter = EmaFilter(alpha=0.35)
roll_filter = EmaFilter(alpha=0.35)

# Performance metrics
global_stats = {
    "fps": 0.0,
    "latency_ms": 0.0,
    "camera_active": False,
    "total_frames": 0,
    "last_state": "SAFE",
    "driver_detected": False
}


@asynccontextmanager
async def lifespan(app: FastAPI):
    global camera_stream, model, fsm
    print("[CabinGuard AI] Initializing Edge AI Server...")

    # 1. Load Settings
    settings = db.get_settings()
    cam_index = settings.get("camera_index", 0)

    # 2. Init FSM with DB thresholds
    fsm = SafetyFSM(
        ear_threshold=settings.get("ear_threshold", 0.22),
        microsleep_duration=settings.get("microsleep_sec", 1.5),
        yawn_mar_threshold=settings.get("yawn_mar_threshold", 0.55),
        yawn_duration=settings.get("yawn_sec", 1.2),
        yaw_threshold=settings.get("yaw_limit", 25.0),
        pitch_down_threshold=settings.get("pitch_limit", 18.0),
        perclos_threshold=settings.get("perclos_threshold", 0.15)
    )

    # 3. Load YOLOv11-Pose Model
    if os.path.exists(WEIGHTS_PATH):
        print(f"[CabinGuard AI] Loading YOLOv11-Pose from {WEIGHTS_PATH}...")
        model = YOLO(WEIGHTS_PATH)
        # Warmup
        dummy = np.zeros((320, 320, 3), dtype=np.uint8)
        model(dummy, imgsz=320, verbose=False)
        print("[CabinGuard AI] Model warmed up successfully!")
    else:
        print(f"[CabinGuard AI] ERROR: Model file not found at {WEIGHTS_PATH}")

    # 4. Start Camera Stream
    print(f"[CabinGuard AI] Starting CameraStream on index {cam_index}...")
    camera_stream = CameraStream(src=cam_index, target_width=640, target_height=480, fps=30)
    camera_stream.start()

    yield

    # Cleanup
    print("[CabinGuard AI] Shutting down CameraStream...")
    if camera_stream:
        camera_stream.stop()
    print("[CabinGuard AI] Server stopped cleanly.")


app = FastAPI(title="CabinGuard AI - Edge AI Server", version="1.0.0", lifespan=lifespan)

# Enable CORS for Next.js frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000", "*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount static file endpoints for saved forensic clips & snapshots
app.mount("/data/events", StaticFiles(directory=EVENTS_DIR), name="events")
app.mount("/data/snapshots", StaticFiles(directory=SNAPSHOTS_DIR), name="snapshots")


# Pydantic Models for REST
class SettingsUpdate(BaseModel):
    ear_threshold: Optional[float] = None
    microsleep_sec: Optional[float] = None
    yawn_mar_threshold: Optional[float] = None
    yawn_sec: Optional[float] = None
    perclos_threshold: Optional[float] = None
    yaw_limit: Optional[float] = None
    pitch_limit: Optional[float] = None
    camera_index: Optional[int] = None
    resolution: Optional[str] = None
    mirror_mode: Optional[int] = None
    buzzer_enabled: Optional[int] = None


class CalibrationRequest(BaseModel):
    profile_name: str
    baseline_ear: float
    baseline_mar: float
    baseline_yaw: float
    baseline_pitch: float


class CameraSourceRequest(BaseModel):
    source: str  # e.g. "0", "1", or path to MP4 video


# --- REST API Endpoints ---

@app.get("/health")
@app.get("/api/system/status")
def get_system_status():
    is_active = camera_stream is not None and camera_stream.is_running
    return {
        "status": "online",
        "camera_active": is_active,
        "device": "CPU (AMD Ryzen 5 6600H - 12 threads)",
        "model": "YOLOv11n-Pose (3.0M params)",
        "resolution": "640x480",
        "fps": global_stats["fps"],
        "latency_ms": global_stats["latency_ms"],
        "driver_state": global_stats["last_state"],
        "driver_detected": global_stats["driver_detected"]
    }


@app.get("/api/settings")
def get_settings():
    return db.get_settings()


@app.put("/api/settings")
def update_settings(payload: SettingsUpdate):
    updates = payload.model_dump(exclude_unset=True)
    updated = db.update_settings(updates)
    # Update active FSM thresholds
    if fsm:
        if "ear_threshold" in updates:
            fsm.ear_threshold = updates["ear_threshold"]
        if "microsleep_sec" in updates:
            fsm.microsleep_duration = updates["microsleep_sec"]
        if "yawn_mar_threshold" in updates:
            fsm.yawn_mar_threshold = updates["yawn_mar_threshold"]
        if "yawn_sec" in updates:
            fsm.yawn_duration = updates["yawn_sec"]
        if "perclos_threshold" in updates:
            fsm.perclos_threshold = updates["perclos_threshold"]
        if "yaw_limit" in updates:
            fsm.yaw_threshold = updates["yaw_limit"]
        if "pitch_limit" in updates:
            fsm.pitch_down_threshold = updates["pitch_limit"]
    return updated


@app.get("/api/events")
def list_events(limit: int = 50, offset: int = 0):
    return db.get_events(limit=limit, offset=offset)


@app.get("/api/events/{event_id}")
def get_event(event_id: int):
    event = db.get_event_by_id(event_id)
    if not event:
        raise HTTPException(status_code=404, detail="Event not found")
    return event


@app.post("/api/calibration/apply")
def apply_calibration(req: CalibrationRequest):
    profile_id = db.save_calibration_profile(
        name=req.profile_name,
        ear=req.baseline_ear,
        mar=req.baseline_mar,
        yaw=req.baseline_yaw,
        pitch=req.baseline_pitch,
        set_active=True
    )
    # Adjust dynamic baseline in FSM
    if fsm:
        fsm.ear_threshold = round(req.baseline_ear * 0.70, 3)
        fsm.yawn_mar_threshold = round(req.baseline_mar * 2.8, 3)
    return {"status": "success", "profile_id": profile_id, "active_thresholds": {
        "ear_threshold": fsm.ear_threshold if fsm else 0.22,
        "yawn_mar_threshold": fsm.yawn_mar_threshold if fsm else 0.55
    }}


@app.post("/api/camera/source")
def switch_camera_source(req: CameraSourceRequest):
    global camera_stream
    src = int(req.source) if req.source.isdigit() else req.source
    if camera_stream:
        camera_stream.stop()
    camera_stream = CameraStream(src=src, target_width=640, target_height=480, fps=30)
    camera_stream.start()
    return {"status": "success", "new_source": str(src)}


# --- WebSocket Telemetry Stream ---

@app.websocket("/ws/monitor")
async def monitor_telemetry_ws(websocket: WebSocket):
    await websocket.accept()
    print("[CabinGuard AI] Frontend client connected to /ws/monitor WebSocket", flush=True)

    prev_time = time.time()
    frame_count = 0
    fps = 30.0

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

    listen_task = asyncio.create_task(client_listener())

    try:
        while True:
            t_start = time.perf_counter()

            if camera_stream is None or not camera_stream.is_running:
                await asyncio.sleep(0.05)
                continue

            frame_obj = camera_stream.read()
            if frame_obj is None or frame_obj.image is None:
                await asyncio.sleep(0.02)
                continue

            frame = frame_obj.image
            height, width = frame.shape[:2]

            # 1. Run YOLOv11-Pose
            t_infer_start = time.perf_counter()
            results = model(frame, imgsz=320, verbose=False, conf=0.30)[0]
            latency_ms = (time.perf_counter() - t_infer_start) * 1000

            # 2. Extract Detections
            raw_detections = []
            if results.boxes is not None and len(results.boxes) > 0:
                boxes = results.boxes.xyxy.cpu().numpy()
                kpts = results.keypoints.data.cpu().numpy() if results.keypoints is not None else []
                for b_idx in range(len(boxes)):
                    k_data = kpts[b_idx] if len(kpts) > b_idx else np.zeros((17, 3))
                    raw_detections.append({
                        "bbox": boxes[b_idx].tolist(),
                        "keypoints": k_data,
                        "track_id": b_idx + 1
                    })

            # 3. Analyze Occupants (OMS)
            occupants = occupant_analyzer.analyze_persons(
                raw_detections, width, height, primary_is_driver=True
            )

            # 4. Extract Driver and run DMS
            driver_occ = next((occ for occ in occupants if occ["role"] == "driver"), None)
            driver_detected = driver_occ is not None

            ear = 0.32
            mar = 0.18
            yaw, pitch, roll = 0.0, 0.0, 0.0
            gaze_dir = "FORWARD"
            landmarks_list = []
            driver_bbox = driver_occ["bbox"] if driver_occ else None
            phone_detected = driver_occ["phoneDetected"] if driver_occ else False
            phone_bbox = None

            if driver_detected and len(raw_detections) > 0:
                primary_kpts = raw_detections[0]["keypoints"]
                head_kpts_5 = [
                    (float(primary_kpts[0, 0]), float(primary_kpts[0, 1]), float(primary_kpts[0, 2]) if primary_kpts.shape[1] > 2 else 0.9),
                    (float(primary_kpts[1, 0]), float(primary_kpts[1, 1]), float(primary_kpts[1, 2]) if primary_kpts.shape[1] > 2 else 0.9),
                    (float(primary_kpts[2, 0]), float(primary_kpts[2, 1]), float(primary_kpts[2, 2]) if primary_kpts.shape[1] > 2 else 0.9),
                    (float(primary_kpts[3, 0]), float(primary_kpts[3, 1]), float(primary_kpts[3, 2]) if primary_kpts.shape[1] > 2 else 0.9),
                    (float(primary_kpts[4, 0]), float(primary_kpts[4, 1]), float(primary_kpts[4, 2]) if primary_kpts.shape[1] > 2 else 0.9),
                ]
                dms_res = landmarks_synth.process(
                    head_kpts_5=head_kpts_5,
                    frame_shape=(height, width),
                    t_now=now if 'now' in locals() else time.time(),
                    ear_thresh=fsm.ear_threshold if fsm else 0.22
                )

                ear = dms_res["ear"]
                mar = dms_res["mar"]
                perclos = dms_res["perclos_60s_pct"]
                yaw = dms_res["head_pose"]["yaw"]
                pitch = dms_res["head_pose"]["pitch"]
                roll = dms_res["head_pose"]["roll"]
                gaze_dir = dms_res["head_pose"]["gaze_status"]

                landmarks_list = [
                    {"x": round(float(pt[0]), 1), "y": round(float(pt[1]), 1)}
                    for pt in dms_res.get("landmarks_50", [])
                ]

                if phone_detected:
                    rw = primary_kpts[10, :2]
                    phone_bbox = [float(rw[0] - 25), float(rw[1] - 40), float(rw[0] + 25), float(rw[1] + 40)]
            else:
                perclos = perclos_tracker.get_perclos()

            # 5. Safety FSM Update
            fsm_res = fsm.update(
                driver_detected=driver_detected,
                ear=ear,
                mar=mar,
                yaw=yaw,
                pitch=pitch,
                roll=roll,
                perclos=perclos,
                phone_detected=phone_detected
            )

            # 6. Check for Safety Violation Trigger -> Record forensic evidence
            if fsm_res["should_trigger_event"] and fsm_res["event_type"]:
                event_name = fsm_res["event_type"]
                ts_str = datetime.now().strftime("%Y%m%d_%H%M%S")
                clip_filename = f"{event_name}_{ts_str}.mp4"
                snapshot_filename = f"{event_name}_{ts_str}.jpg"

                clip_full_path = os.path.join(EVENTS_DIR, clip_filename)
                snapshot_full_path = os.path.join(SNAPSHOTS_DIR, snapshot_filename)

                # Save 5s video clip from Circular Buffer
                saved_clip = camera_stream.export_clip(clip_full_path, duration_sec=5.0)

                # Save snapshot
                cv2.imwrite(snapshot_full_path, frame)

                # Telemetry snapshot
                metrics_payload = {
                    "ear": round(ear, 3),
                    "mar": round(mar, 3),
                    "perclos": round(perclos, 3),
                    "yaw": round(yaw, 1),
                    "pitch": round(pitch, 1),
                    "roll": round(roll, 1),
                    "occupants_count": len(occupants),
                    "phone_detected": phone_detected
                }

                # Log into SQLite
                db.log_safety_event(
                    event_type=event_name,
                    severity=fsm_res["severity"],
                    reason=fsm_res["reason"],
                    metrics=metrics_payload,
                    video_clip_path=f"/data/events/{clip_filename}" if saved_clip else None,
                    snapshot_path=f"/data/snapshots/{snapshot_filename}"
                )
                print(f"[CabinGuard AI] 🚨 Logged Event: {event_name} ({fsm_res['reason']}) -> Saved clip: {clip_filename}", flush=True)

            # 7. Calculate FPS
            frame_count += 1
            now = time.time()
            if now - prev_time >= 1.0:
                fps = frame_count / (now - prev_time)
                frame_count = 0
                prev_time = now

            # Update global stats
            global_stats["fps"] = round(fps, 1)
            global_stats["latency_ms"] = round(latency_ms, 1)
            global_stats["last_state"] = fsm_res["state"]
            global_stats["driver_detected"] = driver_detected

            # 8. Build LiveTelemetryPayload
            payload = {
                "timestamp": round(now, 3),
                "fps": round(fps, 1),
                "latencyMs": round(latency_ms, 1),
                "driverState": fsm_res["state"],
                "alertReason": fsm_res["reason"],
                "driverDetected": driver_detected,
                "driverBbox": driver_bbox,
                "ear": round(ear, 3),
                "mar": round(mar, 3),
                "perclos": round(perclos, 3),
                "headPose": {
                    "yaw": round(yaw, 1),
                    "pitch": round(pitch, 1),
                    "roll": round(roll, 1)
                },
                "gazeDirection": gaze_dir,
                "landmarks": landmarks_list,
                "occupants": occupants,
                "phoneDetected": phone_detected,
                "phoneBbox": phone_bbox,
                "videoSource": camera_stream.source_type,
                "resolution": {"width": width, "height": height}
            }

            # Send over WebSocket
            await websocket.send_text(json.dumps(payload))

            # Throttle to max 30 FPS (~33ms loop)
            t_elapsed = time.perf_counter() - t_start
            sleep_needed = max(0.002, (1.0 / 30.0) - t_elapsed)
            await asyncio.sleep(sleep_needed)

    except WebSocketDisconnect:
        print("[CabinGuard AI] Frontend disconnected from /ws/monitor", flush=True)
    except Exception as e:
        print(f"[CabinGuard AI] WebSocket error: {e}", flush=True)
    finally:
        listen_task.cancel()
