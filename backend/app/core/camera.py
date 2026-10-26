"""
CabinGuard AI - Camera Stream & Ring Buffer Module
Implements threaded video capture with Drop-Oldest mechanism (Ring Buffer N=2)
and circular RAM buffer (150 frames = 5s) for zero-disk-thrashing evidence extraction.
Includes graceful fallback to synthetic cabin driver feed if physical camera is absent.
"""

import cv2
import math
import time
import threading
import numpy as np
from collections import deque
from typing import Optional, Tuple


class CircularVideoBuffer:
    """Stores the latest N frames in memory for forensic extraction."""
    def __init__(self, maxlen: int = 150):
        self.maxlen = maxlen
        self.buffer = deque(maxlen=maxlen)
        self.lock = threading.Lock()

    def append(self, frame_idx: int, timestamp: float, frame: np.ndarray):
        with self.lock:
            self.buffer.append((frame_idx, timestamp, frame.copy()))

    def get_window(self, count: int = 150):
        with self.lock:
            return list(self.buffer)[-count:]

    def export_clip(self, output_path: str, fps: float = 30.0) -> bool:
        """Export current buffer as an MP4 video clip."""
        frames = self.get_window(self.maxlen)
        if not frames:
            return False

        h, w = frames[0][2].shape[:2]
        fourcc = cv2.VideoWriter_fourcc(*'mp4v')
        out = cv2.VideoWriter(output_path, fourcc, fps, (w, h))

        for _, _, f in frames:
            out.write(f)

        out.release()
        return True


class FrameData:
    def __init__(self, index: int, timestamp: float, image: np.ndarray):
        self.index = index
        self.timestamp = timestamp
        self.image = image


class CameraStream:
    """
    Threaded Camera Grabber with Drop-Oldest (Ring Buffer N=2).
    Ensures inference worker never suffers from FIFO delay drift.
    """
    def __init__(self, src=0, target_width: int = 640, target_height: int = 480, fps: int = 30):
        self.src = src
        self.target_width = target_width
        self.target_height = target_height
        self.fps = fps
        self.source_type = "webcam" if isinstance(src, int) else "video"

        self.cap: Optional[cv2.VideoCapture] = None
        self._init_capture()

        # Ring buffer holding at most 2 latest frames
        self.ring_buffer = deque(maxlen=2)
        self.buffer_lock = threading.Lock()

        # Circular RAM buffer for 5-second evidence capture
        self.circular_ram = CircularVideoBuffer(maxlen=150)

        self.frame_idx = 0
        self.running = False
        self.thread: Optional[threading.Thread] = None
        self.synthetic_mode = False

    def _init_capture(self):
        try:
            if isinstance(self.src, int):
                self.cap = cv2.VideoCapture(self.src, cv2.CAP_DSHOW)
            else:
                self.cap = cv2.VideoCapture(self.src)

            if self.cap.isOpened():
                self.cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.target_width)
                self.cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.target_height)
                self.cap.set(cv2.CAP_PROP_FPS, self.fps)
                print(f"[CameraStream] Opened source {self.src} at {self.target_width}x{self.target_height}")
            else:
                print(f"[CameraStream] WARNING: Camera {self.src} could not be opened. Using synthetic fallback.")
                self.synthetic_mode = True
        except Exception as e:
            print(f"[CameraStream] Camera init exception: {e}. Using synthetic fallback.")
            self.synthetic_mode = True

    @property
    def is_running(self) -> bool:
        return self.running

    def start(self):
        if self.running:
            return self
        self.running = True
        self.thread = threading.Thread(target=self._update, daemon=True)
        self.thread.start()
        return self

    def _generate_synthetic_frame(self, t: float) -> np.ndarray:
        """Generates a synthetic driver in vehicle cabin if no webcam available."""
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

    def _update(self):
        while self.running:
            frame = None
            if not self.synthetic_mode and self.cap and self.cap.isOpened():
                ret, raw = self.cap.read()
                if ret and raw is not None:
                    frame = raw
                else:
                    time.sleep(0.01)

            t_now = time.perf_counter()
            if frame is None:
                # Use synthetic fallback or wait
                frame = self._generate_synthetic_frame(t_now)

            self.frame_idx += 1

            # Put in ring buffer (drop oldest)
            with self.buffer_lock:
                self.ring_buffer.append(FrameData(self.frame_idx, t_now, frame))

            # Put in RAM circular buffer
            self.circular_ram.append(self.frame_idx, t_now, frame)

            # Cap grabbing loop at ~30-35 Hz
            time.sleep(0.02)

    def read(self) -> Optional[FrameData]:
        """Reads the newest available frame data."""
        with self.buffer_lock:
            if not self.ring_buffer:
                return None
            return self.ring_buffer[-1]

    def export_clip(self, output_path: str, duration_sec: float = 5.0) -> bool:
        """Export clip from RAM buffer."""
        frames_count = int(duration_sec * self.fps)
        return self.circular_ram.export_clip(output_path, fps=float(self.fps))

    def stop(self):
        """Stop grabbing thread and release the physical webcam (turns off camera LED)."""
        self.running = False
        if self.thread and self.thread.is_alive():
            self.thread.join(timeout=2.0)
        if self.cap is not None:
            try:
                self.cap.release()
            except Exception:
                pass
            self.cap = None
        with self.buffer_lock:
            self.ring_buffer.clear()
        print(f"[CameraStream] Released source {self.src}", flush=True)
