"""
CabinGuard AI - Phone-use confirmation by object detection

Pose geometry alone (wrist near ear / face / chest) cannot tell a phone from a raised hand, a wave,
scratching or drinking. It is only used to PROPOSE a phone event; the event is CONFIRMED only when a
COCO object detector (YOLO11n, class 67 "cell phone") actually sees a phone around the driver's hand.
The detector runs on a crop around the hand and only while the pose cue is present, at a limited rate,
so normal driving costs nothing extra.
"""

import hashlib
import os
import threading
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

import numpy as np

COCO_CELL_PHONE = 67
BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PHONE_WEIGHTS_PATH = os.path.join(BACKEND_DIR, "weights", "yolo11n.pt")
# sha256 of the official ultralytics/assets v8.4.0 yolo11n.pt (verified when loading)
PHONE_WEIGHTS_SHA256 = "0ebbc80d4a7680d14987a577cd21342b65ecfd94632bd9a8da63ae6417644ee1"

PixelBox = tuple[float, float, float, float]


@dataclass(frozen=True)
class PhoneBox:
    box: PixelBox
    confidence: float


class PhoneDetectorProtocol(Protocol):
    def detect(self, frame: np.ndarray, search_box: PixelBox) -> list[PhoneBox]: ...


class YoloPhoneDetector:
    """Runs the COCO detector on a crop of the frame and returns phones in full-frame pixels."""

    def __init__(self, model, lock: threading.Lock, min_confidence: float = 0.35, imgsz: int = 320):
        self.model = model
        self.lock = lock
        self.min_confidence = min_confidence
        self.imgsz = imgsz

    def detect(self, frame: np.ndarray, search_box: PixelBox) -> list[PhoneBox]:
        h, w = frame.shape[:2]
        x1, y1 = max(0, int(search_box[0])), max(0, int(search_box[1]))
        x2, y2 = min(w, int(search_box[2])), min(h, int(search_box[3]))
        if x2 - x1 < 16 or y2 - y1 < 16:
            return []
        crop = frame[y1:y2, x1:x2]
        with self.lock:
            result = self.model(
                crop, imgsz=self.imgsz, classes=[COCO_CELL_PHONE], conf=self.min_confidence, verbose=False
            )[0]
        phones: list[PhoneBox] = []
        if result.boxes is not None:
            for (bx1, by1, bx2, by2), conf in zip(result.boxes.xyxy.cpu().numpy(), result.boxes.conf.cpu().numpy()):
                phones.append(PhoneBox((bx1 + x1, by1 + y1, bx2 + x1, by2 + y1), float(conf)))
        return phones


def load_phone_detector(lock: threading.Lock) -> YoloPhoneDetector | None:
    """Loads the verified COCO weights; None (phone events disabled, never guessed) if unavailable."""
    if not os.path.exists(PHONE_WEIGHTS_PATH):
        print(f"[Phone] WARNING: {PHONE_WEIGHTS_PATH} not found - phone-use detection disabled.", flush=True)
        return None
    with open(PHONE_WEIGHTS_PATH, "rb") as f:
        digest = hashlib.sha256(f.read()).hexdigest()
    if digest != PHONE_WEIGHTS_SHA256:
        print("[Phone] ERROR: yolo11n.pt checksum mismatch - phone-use detection disabled.", flush=True)
        return None
    from ultralytics import YOLO

    model = YOLO(PHONE_WEIGHTS_PATH)
    model(np.zeros((320, 320, 3), dtype=np.uint8), imgsz=320, verbose=False)
    return YoloPhoneDetector(model, lock)


def search_box_around(center: tuple[float, float], side: float, frame_shape: tuple[int, ...]) -> PixelBox:
    """Square region (clipped to the frame) in which a phone held by this hand must appear."""
    h, w = frame_shape[:2]
    half = side / 2.0
    return (max(0.0, center[0] - half), max(0.0, center[1] - half), min(float(w), center[0] + half),
            min(float(h), center[1] + half))


class PhoneConfirmer:
    """
    Per-session state: decides "phone in use" from the pose cue + recent detector confirmation.
    - No pose cue  -> False (a phone lying on the seat is not "in use")
    - Pose cue     -> detector is queried at most every `check_interval_sec`; the phone counts as
                      present for `memory_sec` after the last sighting (hands partly hide it)
    - No detector  -> always False: an unconfirmable phone event is never raised
    """

    def __init__(
        self,
        detector: PhoneDetectorProtocol | None,
        clock: Callable[[], float],
        check_interval_sec: float = 0.2,
        memory_sec: float = 1.0,
    ):
        self.detector = detector
        self.clock = clock
        self.check_interval_sec = check_interval_sec
        self.memory_sec = memory_sec
        self._last_check: float | None = None
        self._last_seen: float | None = None
        self._last_box: PhoneBox | None = None

    def reset(self):
        self._last_check = None
        self._last_seen = None
        self._last_box = None

    def update(self, frame: np.ndarray, pose_cue: bool, search_box: PixelBox | None) -> PhoneBox | None:
        """Returns the confirmed phone box, or None when no phone use is confirmed."""
        if not pose_cue or search_box is None or self.detector is None:
            self.reset()
            return None
        now = self.clock()
        if self._last_check is None or now - self._last_check >= self.check_interval_sec:
            self._last_check = now
            phones = self.detector.detect(frame, search_box)
            if phones:
                self._last_seen = now
                self._last_box = max(phones, key=lambda p: p.confidence)
        if self._last_seen is not None and now - self._last_seen <= self.memory_sec:
            return self._last_box
        return None
