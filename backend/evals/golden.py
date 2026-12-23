"""
CabinGuard AI - Golden-video evaluation

Replays labeled clips through the REAL monitoring pipeline (YOLO-Pose + MediaPipe DMS + OMS + FSM +
camera-health monitor), driven by video time instead of wall time, and compares the events it raises
with the expected ones written in a label file next to each clip.

Label file (<clip>.json, same folder as the video):
{
  "video": "02_microsleep.mp4",
  "description": "Nhắm mắt 2 giây ở giây thứ 4",
  "expected_events": [{"type": "MICROSLEEP", "start_sec": 4.0}],
  "ignore_events": ["NO_FACE"]
}
`start_sec` is when the behaviour BEGINS in the video; the detector is allowed up to `max_delay_sec`
(onset duration + latency) to report it. Every detected event that matches no expected event and is
not ignored counts as a false alarm.
"""

import json
import os
import threading
from dataclasses import asdict, dataclass, field
from typing import Literal

import cv2
from pydantic import BaseModel, ConfigDict, Field, field_validator
from ultralytics import YOLO

from app.core.camera import CameraHealthMonitor
from app.core.pipeline import PipelineSession
from app.cv.phone import PhoneDetectorProtocol, load_phone_detector

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEIGHTS_PATH = os.path.join(BACKEND_DIR, "weights", "yolo11n-pose.pt")
GOLDEN_DIR = os.path.join(BACKEND_DIR, "evals", "golden")
VIDEO_EXTENSIONS = (".mp4", ".avi", ".mov", ".mkv", ".webm")

EventType = Literal[
    "MICROSLEEP", "PERCLOS_HIGH", "PHONE_USE", "DISTRACTION", "YAWN", "UNBELTED", "NO_FACE", "CAMERA_FAULT"
]

# A detection may arrive slightly before the labeled start (labeling precision)
EARLY_TOLERANCE_SEC = 0.5

# SafetyFSM parameters a label may override (anything else is a typo and is rejected)
FSM_OVERRIDABLE = {
    "ear_threshold", "microsleep_duration", "yawn_mar_threshold", "yawn_duration", "yaw_threshold",
    "pitch_down_threshold", "distraction_duration", "perclos_threshold", "phone_duration",
    "unbelted_duration", "no_face_duration", "episode_gap_sec",
}


class ExpectedEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: EventType
    start_sec: float = Field(ge=0)
    max_delay_sec: float = Field(default=4.0, gt=0, le=60)
    note: str = ""


class ClipLabel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    video: str = Field(min_length=1)
    description: str = ""
    expected_events: list[ExpectedEvent] = []
    ignore_events: list[EventType] = []
    fsm: dict[str, float] = {}
    driver_roi: tuple[float, float, float, float] | None = None
    pose_zeros: tuple[float, float] = (0.0, 0.0)
    # Process every Nth frame (simulates a slower device)
    stride: int = Field(default=1, ge=1, le=10)

    @field_validator("fsm")
    @classmethod
    def _known_fsm_keys(cls, value: dict[str, float]) -> dict[str, float]:
        unknown = set(value) - FSM_OVERRIDABLE
        if unknown:
            raise ValueError(f"Tham số FSM không hợp lệ: {sorted(unknown)}")
        return value


@dataclass(frozen=True)
class DetectedEvent:
    type: str
    start_sec: float
    end_sec: float


@dataclass
class MatchResult:
    matched: list[tuple[ExpectedEvent, DetectedEvent]] = field(default_factory=list)
    missed: list[ExpectedEvent] = field(default_factory=list)
    false_alarms: list[DetectedEvent] = field(default_factory=list)


def match_events(
    expected: list[ExpectedEvent], detected: list[DetectedEvent], ignore: list[str] | None = None
) -> MatchResult:
    """One-to-one greedy matching in time order; each detection can satisfy at most one expectation."""
    result = MatchResult()
    available = sorted(detected, key=lambda d: d.start_sec)
    for exp in sorted(expected, key=lambda e: e.start_sec):
        window = (exp.start_sec - EARLY_TOLERANCE_SEC, exp.start_sec + exp.max_delay_sec)
        hit = next(
            (d for d in available if d.type == exp.type and window[0] <= d.start_sec <= window[1]), None
        )
        if hit is None:
            result.missed.append(exp)
        else:
            available.remove(hit)
            result.matched.append((exp, hit))
    ignored = set(ignore or [])
    result.false_alarms = [d for d in available if d.type not in ignored]
    return result


class VideoClock:
    """Pipeline clock that follows the video timeline, so durations are right at any replay speed."""

    def __init__(self, origin: float = 1000.0):
        self.origin = origin
        self.video_sec = 0.0

    def __call__(self) -> float:
        return self.origin + self.video_sec


@dataclass
class ClipResult:
    label: ClipLabel
    duration_sec: float
    frames_processed: int
    detected: list[DetectedEvent]
    match: MatchResult


def load_labels(golden_dir: str) -> list[tuple[ClipLabel, str]]:
    """(label, video path) for every *.json label whose video exists; files starting with '_' are examples."""
    found: list[tuple[ClipLabel, str]] = []
    for name in sorted(os.listdir(golden_dir)) if os.path.isdir(golden_dir) else []:
        if not name.endswith(".json") or name.startswith("_"):
            continue
        with open(os.path.join(golden_dir, name), encoding="utf-8") as f:
            label = ClipLabel.model_validate(json.load(f))
        found.append((label, os.path.join(golden_dir, label.video)))
    return found


def load_model() -> YOLO:
    if not os.path.exists(WEIGHTS_PATH):
        raise FileNotFoundError(f"Không tìm thấy trọng số mô hình: {WEIGHTS_PATH}")
    return YOLO(WEIGHTS_PATH)


def load_phone() -> PhoneDetectorProtocol | None:
    return load_phone_detector(threading.Lock())


def replay_clip(
    label: ClipLabel,
    video_path: str,
    model: YOLO,
    model_lock: threading.Lock,
    phone_detector: PhoneDetectorProtocol | None = None,
) -> ClipResult:
    capture = cv2.VideoCapture(video_path)
    if not capture.isOpened():
        raise OSError(f"Không mở được video: {video_path}")
    fps = capture.get(cv2.CAP_PROP_FPS) or 30.0

    clock = VideoClock()
    session = PipelineSession(
        model, model_lock, dict(label.fsm), label.pose_zeros, label.driver_roi, clock=clock,
        phone_detector=phone_detector,
    )
    health = CameraHealthMonitor(start_time=clock())

    detected: list[DetectedEvent] = []
    open_event: tuple[str, float] | None = None
    index, processed = 0, 0
    try:
        while True:
            ok, frame = capture.read()
            if not ok:
                break
            index += 1
            if (index - 1) % label.stride:
                continue
            clock.video_sec = (index - 1) / fps
            now = clock()
            health.update(frame, now)
            status = health.status(now)
            fsm_res = session.report_camera_fault(status.reason or "") if not status.ok else session.process(frame)["fsm"]
            processed += 1

            if fsm_res["episode_closed"] and open_event is not None:
                detected.append(DetectedEvent(open_event[0], open_event[1], clock.video_sec))
                open_event = None
            if fsm_res["should_trigger_event"] and fsm_res["event_type"]:
                open_event = (fsm_res["event_type"], clock.video_sec)
    finally:
        capture.release()

    duration = index / fps
    if open_event is not None:
        detected.append(DetectedEvent(open_event[0], open_event[1], duration))
    return ClipResult(
        label=label,
        duration_sec=round(duration, 2),
        frames_processed=processed,
        detected=detected,
        match=match_events(label.expected_events, detected, list(label.ignore_events)),
    )


@dataclass
class TypeStats:
    expected: int = 0
    detected_ok: int = 0
    false_alarms: int = 0
    latencies: list[float] = field(default_factory=list)

    @property
    def recall(self) -> float | None:
        return self.detected_ok / self.expected if self.expected else None


@dataclass
class EvalSummary:
    clips: int
    total_minutes: float
    per_type: dict[str, TypeStats]
    overall_recall: float | None
    false_alarms: int
    false_alarms_per_hour: float


def summarize(results: list[ClipResult]) -> EvalSummary:
    per_type: dict[str, TypeStats] = {}
    for res in results:
        for exp in res.label.expected_events:
            per_type.setdefault(exp.type, TypeStats()).expected += 1
        for exp, det in res.match.matched:
            stats = per_type[exp.type]
            stats.detected_ok += 1
            stats.latencies.append(round(det.start_sec - exp.start_sec, 2))
        for fa in res.match.false_alarms:
            per_type.setdefault(fa.type, TypeStats()).false_alarms += 1

    expected = sum(s.expected for s in per_type.values())
    ok = sum(s.detected_ok for s in per_type.values())
    false_alarms = sum(s.false_alarms for s in per_type.values())
    hours = sum(r.duration_sec for r in results) / 3600.0
    return EvalSummary(
        clips=len(results),
        total_minutes=round(hours * 60, 2),
        per_type=per_type,
        overall_recall=(ok / expected) if expected else None,
        false_alarms=false_alarms,
        false_alarms_per_hour=round(false_alarms / hours, 2) if hours > 0 else 0.0,
    )


def summary_to_dict(summary: EvalSummary, results: list[ClipResult]) -> dict:
    return {
        "summary": {
            "clips": summary.clips,
            "total_minutes": summary.total_minutes,
            "overall_recall": summary.overall_recall,
            "false_alarms": summary.false_alarms,
            "false_alarms_per_hour": summary.false_alarms_per_hour,
            "per_type": {
                t: {**asdict(s), "recall": s.recall} for t, s in sorted(summary.per_type.items())
            },
        },
        "clips": [
            {
                "video": r.label.video,
                "duration_sec": r.duration_sec,
                "frames_processed": r.frames_processed,
                "detected": [asdict(d) for d in r.detected],
                "missed": [e.model_dump() for e in r.match.missed],
                "false_alarms": [asdict(d) for d in r.match.false_alarms],
            }
            for r in results
        ],
    }
