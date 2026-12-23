"""
Unit tests for camera health monitoring, evidence clip recording and data retention.
No camera hardware, no model weights required.
"""

import os
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone

import av
import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.core.camera import CameraHealthMonitor, JpegRingBuffer  # noqa: E402
from app.core.recorder import ClipJob, ClipRecorder  # noqa: E402
from app.core.retention import run_retention  # noqa: E402
from app.database import DatabaseManager  # noqa: E402


def _scene(i: int) -> np.ndarray:
    img = np.full((240, 320, 3), 60, np.uint8)
    cv2.rectangle(img, (i % 280, 60), (i % 280 + 40, 120), (0, 200, 255), -1)
    noise = np.random.default_rng(i).integers(0, 20, img.shape, dtype=np.uint8)
    return cv2.add(img, noise)


class TestCameraHealth(unittest.TestCase):
    def setUp(self):
        self.mon = CameraHealthMonitor(signal_timeout_sec=1.5, fault_hold_sec=2.0, startup_grace_sec=3.0)
        self.t = time.monotonic()

    def _feed(self, frame_fn, seconds: float, fps: int = 10):
        for i in range(int(seconds * fps)):
            self.t += 1 / fps
            self.mon.update(frame_fn(i), self.t)

    def test_normal_scene_is_healthy(self):
        self._feed(_scene, seconds=5)
        self.assertTrue(self.mon.status(self.t).ok)

    def test_open_error_reported_immediately(self):
        status = CameraHealthMonitor().status(time.monotonic(), "Không mở được camera #0")
        self.assertFalse(status.ok)
        self.assertIn("Không mở được", status.reason)

    def test_signal_loss(self):
        self._feed(_scene, seconds=1)
        self.assertFalse(self.mon.status(self.t + 2.0).ok)

    def test_covered_lens(self):
        black = np.zeros((240, 320, 3), np.uint8)
        self._feed(lambda i: black, seconds=1.0)
        self.assertTrue(self.mon.status(self.t).ok, "short occlusion must not fault")
        self._feed(lambda i: black, seconds=1.5)
        status = self.mon.status(self.t)
        self.assertFalse(status.ok)
        self.assertIn("che", status.reason)

    def test_frozen_image(self):
        frozen = _scene(7)
        self._feed(lambda i: frozen, seconds=2.5)
        self.assertTrue(self.mon.status(self.t).ok, "a 2.5 s repeat is not yet a frozen camera")
        self._feed(lambda i: frozen, seconds=1.0)
        status = self.mon.status(self.t)
        self.assertFalse(status.ok)
        self.assertIn("đứng", status.reason)

    def test_still_driver_with_sensor_noise_is_not_frozen(self):
        # Regression: a driver holding still (eyes closed / mouth open) in front of a static background.
        # Only sensor noise changes between frames; this must never read as a frozen camera.
        still = np.full((480, 640, 3), 200, np.uint8)  # bright wall
        cv2.circle(still, (320, 240), 130, (120, 150, 200), -1)  # face
        cv2.ellipse(still, (320, 150), (140, 70), 0, 180, 360, (30, 30, 30), -1)  # dark hair
        cv2.rectangle(still, (470, 200), (600, 480), (40, 40, 150), -1)  # wardrobe
        rng = np.random.default_rng(3)

        def noisy(_: int) -> np.ndarray:
            noise = rng.integers(-2, 3, still.shape, dtype=np.int16)
            return np.clip(still.astype(np.int16) + noise, 0, 255).astype(np.uint8)

        self._feed(noisy, seconds=10, fps=15)
        status = self.mon.status(self.t)
        self.assertTrue(status.ok, status.reason)


class TestClipRecorder(unittest.TestCase):
    def test_pre_and_post_roll_clip_is_h264(self):
        buf = JpegRingBuffer(max_seconds=10)
        done = threading.Event()
        result: dict[str, str | None] = {}

        def on_done(event_id: int, path: str | None):
            result["path"] = path
            done.set()

        recorder = ClipRecorder(pre_sec=1.0, post_sec=0.5)
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "clip.mp4")
            t0 = time.monotonic()
            for i in range(30):  # 1s of pre-roll history
                buf.append_frame(t0 - 1.0 + i / 30, _scene(i))
            recorder.schedule(ClipJob(1, buf, t0, out, on_done))
            for i in range(15):  # post-roll frames arriving after the event
                buf.append_frame(t0 + i / 30, _scene(100 + i))
            self.assertTrue(done.wait(timeout=10))
            recorder.stop()

            self.assertEqual(result["path"], out)
            with av.open(out) as container:
                stream = container.streams.video[0]
                self.assertEqual(stream.codec_context.name, "h264")
                frames = sum(1 for _ in container.decode(stream))
            self.assertGreaterEqual(frames, 40)

    def test_empty_buffer_reports_no_clip(self):
        done = threading.Event()
        result: dict[str, str | None] = {}

        def on_done(event_id: int, path: str | None):
            result["path"] = path
            done.set()

        recorder = ClipRecorder(pre_sec=0.5, post_sec=0.0)
        recorder.schedule(ClipJob(1, JpegRingBuffer(5), time.monotonic(), "unused.mp4", on_done))
        self.assertTrue(done.wait(timeout=5))
        recorder.stop()
        self.assertIsNone(result["path"])


class TestRetention(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        root = self.tmp.name
        self.dirs = {"events": os.path.join(root, "events"), "snapshots": os.path.join(root, "snapshots")}
        for d in self.dirs.values():
            os.makedirs(d)
        self.db = DatabaseManager(os.path.join(root, "test.db"))

    def tearDown(self):
        self.tmp.cleanup()

    def _media(self, kind: str, name: str, size: int, age_sec: float = 0) -> str:
        path = os.path.join(self.dirs[kind], name)
        with open(path, "wb") as f:
            f.write(b"x" * size)
        mtime = time.time() - age_sec
        os.utime(path, (mtime, mtime))
        return f"/data/{kind}/{name}"

    def test_expired_events_and_files_removed(self):
        old_snap = self._media("snapshots", "old.jpg", 10)
        new_snap = self._media("snapshots", "new.jpg", 10)
        old_id = self.db.log_safety_event("YAWN", "LOW", "old", {}, snapshot_path=old_snap)
        new_id = self.db.log_safety_event("YAWN", "LOW", "new", {}, snapshot_path=new_snap)

        report = run_retention(self.db, self.dirs, retention_days=30, max_media_bytes=10**9,
                               now=datetime.now(timezone.utc) + timedelta(days=31))
        # Both are older than 30 days relative to "now + 31 days"
        self.assertEqual(report.events_deleted_files, 2)
        self.assertIsNone(self.db.get_event_by_id(old_id))
        self.assertIsNone(self.db.get_event_by_id(new_id))
        self.assertEqual(os.listdir(self.dirs["snapshots"]), [])

    def test_recent_events_kept(self):
        snap = self._media("snapshots", "keep.jpg", 10)
        event_id = self.db.log_safety_event("YAWN", "LOW", "keep", {}, snapshot_path=snap)
        run_retention(self.db, self.dirs, retention_days=30, max_media_bytes=10**9)
        self.assertIsNotNone(self.db.get_event_by_id(event_id))
        self.assertTrue(os.path.exists(os.path.join(self.dirs["snapshots"], "keep.jpg")))

    def test_disk_quota_removes_oldest_first(self):
        oldest = self._media("events", "a.mp4", 600, age_sec=300)
        self._media("events", "b.mp4", 600, age_sec=200)
        self._media("snapshots", "c.jpg", 600, age_sec=100)
        event_id = self.db.log_safety_event("NO_FACE", "HIGH", "x", {}, video_clip_path=oldest)

        report = run_retention(self.db, self.dirs, retention_days=30, max_media_bytes=1300)
        self.assertEqual(report.quota_deleted_files, 1)
        self.assertFalse(os.path.exists(os.path.join(self.dirs["events"], "a.mp4")))
        self.assertTrue(os.path.exists(os.path.join(self.dirs["events"], "b.mp4")))
        self.assertIsNone(self.db.get_event_by_id(event_id)["video_clip_path"])

    def test_close_event_sets_duration(self):
        event_id = self.db.log_safety_event("NO_FACE", "HIGH", "x", {})
        started = datetime.fromisoformat(self.db.get_event_by_id(event_id)["timestamp"])
        self.db.close_event(event_id, started + timedelta(seconds=42.3))
        event = self.db.get_event_by_id(event_id)
        self.assertEqual(event["duration_sec"], 42.3)
        self.assertIsNotNone(event["ended_at"])


if __name__ == "__main__":
    unittest.main()
