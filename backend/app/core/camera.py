"""
CabinGuard AI - Camera Stream, Health Monitor & Evidence Ring Buffer
- Threaded capture with Drop-Oldest (Ring Buffer N=2) so inference never lags behind
- JPEG ring buffer (pre-roll + post-roll seconds) for evidence clips, ~10-20x less RAM than raw frames
- Camera health monitoring: no signal, covered/dark lens, frozen image. A broken camera is
  reported as a fault instead of being silently replaced.
- Synthetic cabin feed only when explicitly allowed (DEMO_MODE)
"""

import cv2
import hashlib
import math
import time
import threading
import numpy as np
from collections import deque
from dataclasses import dataclass

EVIDENCE_JPEG_QUALITY = 80


@dataclass(frozen=True)
class BufferedFrame:
    timestamp: float  # time.monotonic()
    jpeg: bytes


class JpegRingBuffer:
    """Keeps the last `max_seconds` of frames as JPEG bytes for evidence extraction."""

    def __init__(self, max_seconds: float):
        self.max_seconds = max_seconds
        self._frames: deque[BufferedFrame] = deque()
        self._lock = threading.Lock()

    def append_jpeg(self, timestamp: float, jpeg: bytes):
        with self._lock:
            self._frames.append(BufferedFrame(timestamp, jpeg))
            cutoff = timestamp - self.max_seconds
            while self._frames and self._frames[0].timestamp < cutoff:
                self._frames.popleft()

    def append_frame(self, timestamp: float, frame: np.ndarray):
        ok, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), EVIDENCE_JPEG_QUALITY])
        if ok:
            self.append_jpeg(timestamp, buf.tobytes())

    def window(self, start: float, end: float) -> list[BufferedFrame]:
        with self._lock:
            return [f for f in self._frames if start <= f.timestamp <= end]


@dataclass(frozen=True)
class HealthStatus:
    ok: bool
    reason: str | None = None


class CameraHealthMonitor:
    """
    Detects conditions in which the driver cannot be monitored:
    - no frames for `signal_timeout_sec`
    - covered lens / black image (very low contrast) for `fault_hold_sec`
    - frozen image: byte-identical consecutive frames for `frozen_hold_sec`. A working sensor always
      adds noise, so even a perfectly still driver never produces identical frames, whereas a hung
      camera / driver re-delivers the same buffer. (Comparing downscaled images instead flagged a
      driver holding still with eyes closed - exactly the microsleep case that must be detected.)
    """

    def __init__(
        self,
        signal_timeout_sec: float = 1.5,
        fault_hold_sec: float = 2.0,
        startup_grace_sec: float = 3.0,
        dark_std_threshold: float = 6.0,
        frozen_hold_sec: float = 3.0,
        start_time: float | None = None,
    ):
        self.signal_timeout_sec = signal_timeout_sec
        self.fault_hold_sec = fault_hold_sec
        self.startup_grace_sec = startup_grace_sec
        self.dark_std_threshold = dark_std_threshold
        self.frozen_hold_sec = frozen_hold_sec

        # Same clock as the timestamps passed to update()/status() (video time when replaying clips)
        self._created_at = time.monotonic() if start_time is None else start_time
        self._last_frame_at: float | None = None
        self._dark_since: float | None = None
        self._frozen_since: float | None = None
        self._prev_digest: bytes | None = None
        self._lock = threading.Lock()

    def update(self, frame: np.ndarray, now: float):
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if frame.ndim == 3 else frame
        thumb = cv2.resize(gray, (32, 24), interpolation=cv2.INTER_AREA).astype(np.float32)
        is_dark = float(thumb.std()) < self.dark_std_threshold
        digest = hashlib.blake2b(np.ascontiguousarray(frame).data, digest_size=16).digest()
        with self._lock:
            is_frozen = digest == self._prev_digest
            self._prev_digest = digest
            self._last_frame_at = now
            self._dark_since = (self._dark_since or now) if is_dark else None
            self._frozen_since = (self._frozen_since or now) if is_frozen and not is_dark else None

    def status(self, now: float, open_error: str | None = None) -> HealthStatus:
        with self._lock:
            last_frame_at = self._last_frame_at
            dark_since = self._dark_since
            frozen_since = self._frozen_since
        if last_frame_at is None:
            if open_error:
                return HealthStatus(False, open_error)
            if now - self._created_at < self.startup_grace_sec:
                return HealthStatus(True)
            return HealthStatus(False, "Không nhận được hình ảnh từ camera")
        if now - last_frame_at > self.signal_timeout_sec:
            return HealthStatus(False, open_error or "Mất tín hiệu camera")
        if dark_since is not None and now - dark_since >= self.fault_hold_sec:
            return HealthStatus(False, "Camera bị che hoặc hình ảnh quá tối")
        if frozen_since is not None and now - frozen_since >= self.frozen_hold_sec:
            return HealthStatus(False, "Hình ảnh camera bị đứng")
        return HealthStatus(True)


class FrameData:
    def __init__(self, index: int, timestamp: float, image: np.ndarray):
        self.index = index
        self.timestamp = timestamp
        self.image = image


class CameraStream:
    """
    Threaded Camera Grabber with Drop-Oldest (Ring Buffer N=2).
    Ensures inference worker never suffers from FIFO delay drift.
    Re-opens the device automatically after read failures.
    """
    REOPEN_INTERVAL_SEC = 2.0
    MAX_CONSECUTIVE_READ_FAILURES = 15

    def __init__(
        self,
        src: int = 0,
        target_width: int = 640,
        target_height: int = 480,
        fps: int = 30,
        evidence_seconds: float = 10.0,
        allow_synthetic: bool = False,
    ):
        self.src = src
        self.target_width = target_width
        self.target_height = target_height
        self.fps = fps
        self.allow_synthetic = allow_synthetic
        self.source_type = "webcam"

        self.cap: cv2.VideoCapture | None = None
        self.synthetic_mode = False
        self.open_error: str | None = None

        # Ring buffer holding at most 2 latest frames
        self.ring_buffer: deque[FrameData] = deque(maxlen=2)
        self.buffer_lock = threading.Lock()

        self.evidence = JpegRingBuffer(max_seconds=evidence_seconds)
        self.health = CameraHealthMonitor()

        self.frame_idx = 0
        self.running = False
        self.thread: threading.Thread | None = None
        self._last_open_attempt = 0.0
        self._read_failures = 0
        self._init_capture()

    def _init_capture(self):
        self._last_open_attempt = time.monotonic()
        try:
            self.cap = cv2.VideoCapture(self.src, cv2.CAP_DSHOW)
            if self.cap.isOpened():
                self.cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.target_width)
                self.cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.target_height)
                self.cap.set(cv2.CAP_PROP_FPS, self.fps)
                self.open_error = None
                print(f"[CameraStream] Opened source {self.src} at {self.target_width}x{self.target_height}")
                return
            self._release_capture()
        except Exception as e:
            print(f"[CameraStream] Camera init exception: {e}")
            self._release_capture()

        if self.allow_synthetic:
            print(f"[CameraStream] Camera {self.src} unavailable -> synthetic feed (DEMO_MODE).")
            self.synthetic_mode = True
            self.source_type = "synthetic"
        else:
            self.open_error = f"Không mở được camera #{self.src}"
            print(f"[CameraStream] ERROR: camera {self.src} could not be opened (will retry).")

    def _release_capture(self):
        if self.cap is not None:
            try:
                self.cap.release()
            except Exception:
                pass
            self.cap = None

    @property
    def is_running(self) -> bool:
        return self.running

    def health_status(self) -> HealthStatus:
        return self.health.status(time.monotonic(), self.open_error)

    def start(self):
        if self.running:
            return self
        self.running = True
        self.thread = threading.Thread(target=self._update, daemon=True)
        self.thread.start()
        return self

    def _generate_synthetic_frame(self, t: float) -> np.ndarray:
        """Generates a synthetic driver in vehicle cabin (DEMO_MODE only)."""
        w, h = self.target_width, self.target_height
        img = np.zeros((h, w, 3), dtype=np.uint8)

        # Cabin background
        cv2.rectangle(img, (0, 0), (w, int(h * 0.45)), (25, 28, 36), -1)
        cv2.rectangle(img, (0, int(h * 0.45)), (w, h), (18, 20, 26), -1)

        # Steering wheel arc
        cv2.ellipse(img, (int(w * 0.42), int(h * 0.85)), (110, 80), 0, 0, 360, (50, 55, 65), 18)

        # Synthetic driver head
        head_cx = int(w * 0.42 + math.sin(t * 0.8) * 8)
        head_cy = int(h * 0.38 + math.cos(t * 0.5) * 4)
        cv2.circle(img, (head_cx, head_cy), 55, (160, 140, 130), -1)

        # Torso
        cv2.ellipse(img, (head_cx, int(h * 0.70)), (85, 110), 0, 0, 360, (70, 75, 90), -1)

        # Eyes
        eye_y = head_cy - 8
        is_blink = (int(t * 2) % 6 == 0)
        if is_blink:
            cv2.line(img, (head_cx - 24, eye_y), (head_cx - 10, eye_y), (30, 30, 30), 2)
            cv2.line(img, (head_cx + 10, eye_y), (head_cx + 24, eye_y), (30, 30, 30), 2)
        else:
            cv2.circle(img, (head_cx - 17, eye_y), 5, (230, 230, 230), -1)
            cv2.circle(img, (head_cx - 17, eye_y), 2, (30, 30, 30), -1)
            cv2.circle(img, (head_cx + 17, eye_y), 5, (230, 230, 230), -1)
            cv2.circle(img, (head_cx + 17, eye_y), 2, (30, 30, 30), -1)

        # Mouth
        cv2.ellipse(img, (head_cx, head_cy + 22), (12, 4), 0, 0, 360, (120, 50, 50), -1)

        return img

    def _read_frame(self) -> np.ndarray | None:
        if self.synthetic_mode:
            time.sleep(1.0 / self.fps)
            return self._generate_synthetic_frame(time.perf_counter())

        if self.cap is None:
            if time.monotonic() - self._last_open_attempt >= self.REOPEN_INTERVAL_SEC:
                self._init_capture()
            else:
                time.sleep(0.05)
            return None

        ret, raw = self.cap.read()
        if ret and raw is not None:
            self._read_failures = 0
            return raw

        self._read_failures += 1
        if self._read_failures >= self.MAX_CONSECUTIVE_READ_FAILURES:
            print(f"[CameraStream] {self._read_failures} consecutive read failures -> reopening.", flush=True)
            self._read_failures = 0
            self._release_capture()
            self.open_error = "Mất kết nối camera, đang thử kết nối lại"
        time.sleep(0.02)
        return None

    def _update(self):
        while self.running:
            frame = self._read_frame()
            if frame is None:
                continue

            t_now = time.monotonic()
            self.frame_idx += 1
            with self.buffer_lock:
                self.ring_buffer.append(FrameData(self.frame_idx, t_now, frame))
            self.health.update(frame, t_now)
            self.evidence.append_frame(t_now, frame)

    def read(self) -> FrameData | None:
        """Reads the newest available frame data."""
        with self.buffer_lock:
            if not self.ring_buffer:
                return None
            return self.ring_buffer[-1]

    def stop(self):
        """Stop grabbing thread and release the physical webcam (turns off camera LED)."""
        self.running = False
        if self.thread and self.thread.is_alive():
            self.thread.join(timeout=2.0)
        self._release_capture()
        with self.buffer_lock:
            self.ring_buffer.clear()
        print(f"[CameraStream] Released source {self.src}", flush=True)
