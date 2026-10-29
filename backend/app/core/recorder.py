"""
CabinGuard AI - Background evidence clip recorder
- Waits for the post-roll, then encodes [t_event - pre, t_event + post] from a JpegRingBuffer
- H.264 (yuv420p, faststart) MP4 that plays in every browser; encoding never blocks the stream
"""

import queue
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from fractions import Fraction

import av
import cv2
import numpy as np

from app.core.camera import BufferedFrame, JpegRingBuffer

# Preferred H.264 encoders, first available wins (libx264 in PyAV wheels; Media Foundation / NVENC fallbacks)
H264_ENCODERS = ("libx264", "h264_mf", "h264_nvenc")
# Millisecond timestamps keep the real (variable) capture timing in the clip
_MS_TIME_BASE = Fraction(1, 1000)


def _pick_encoder() -> str:
    for name in H264_ENCODERS:
        if name in av.codecs_available:
            return name
    raise RuntimeError("Không có bộ mã hóa H.264 khả dụng trong PyAV")


def encode_h264_mp4(frames: list[BufferedFrame], output_path: str) -> bool:
    """Encode JPEG frames to an H.264 MP4 using their real timestamps (variable frame rate)."""
    decoded = [
        (f.timestamp, cv2.imdecode(np.frombuffer(f.jpeg, np.uint8), cv2.IMREAD_COLOR)) for f in frames
    ]
    decoded = [(t, img) for t, img in decoded if img is not None]
    if len(decoded) < 2:
        return False

    height, width = decoded[0][1].shape[:2]
    width -= width % 2  # yuv420p needs even dimensions
    height -= height % 2
    t0 = decoded[0][0]

    with av.open(output_path, mode="w", options={"movflags": "faststart"}) as container:
        stream = container.add_stream(_pick_encoder(), rate=30)
        stream.width, stream.height = width, height
        stream.pix_fmt = "yuv420p"
        stream.codec_context.time_base = _MS_TIME_BASE
        if stream.codec_context.name == "libx264":
            stream.options = {"preset": "veryfast", "crf": "28"}

        last_pts = -1
        for t, img in decoded:
            pts = max(last_pts + 1, int(round((t - t0) * 1000)))
            last_pts = pts
            frame = av.VideoFrame.from_ndarray(img[:height, :width], format="bgr24")
            frame.pts = pts
            frame.time_base = _MS_TIME_BASE
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    return True


@dataclass
class ClipJob:
    event_id: int
    buffer: JpegRingBuffer
    event_time: float  # time.monotonic() at which the event started
    output_path: str
    on_done: Callable[[int, str | None], None]


class ClipRecorder:
    """Single background worker: jobs share the same post-roll delay, so FIFO == due order."""

    def __init__(self, pre_sec: float, post_sec: float):
        self.pre_sec = pre_sec
        self.post_sec = post_sec
        self._stopped = threading.Event()
        self._jobs: queue.Queue[ClipJob | None] = queue.Queue()
        self._thread = threading.Thread(target=self._run, name="clip-recorder", daemon=True)
        self._thread.start()

    def schedule(self, job: ClipJob):
        if not self._stopped.is_set():
            self._jobs.put(job)

    def stop(self, timeout: float = 5.0):
        self._stopped.set()
        self._jobs.put(None)
        self._thread.join(timeout=timeout)

    def _run(self):
        while not self._stopped.is_set():
            try:
                job = self._jobs.get(timeout=0.5)
            except queue.Empty:
                continue
            if job is None:
                return
            wait = job.event_time + self.post_sec - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            frames = job.buffer.window(job.event_time - self.pre_sec, job.event_time + self.post_sec)
            path: str | None = None
            try:
                if encode_h264_mp4(frames, job.output_path):
                    path = job.output_path
            except Exception as e:
                print(f"[ClipRecorder] Encoding failed for event #{job.event_id}: {e}", flush=True)
            try:
                job.on_done(job.event_id, path)
            except Exception as e:
                print(f"[ClipRecorder] on_done failed for event #{job.event_id}: {e}", flush=True)
