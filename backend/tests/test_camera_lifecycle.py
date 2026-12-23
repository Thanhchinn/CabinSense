"""
Server-camera lifecycle, WebSocket send serialization and UTC timestamps.
A FakeCamera replaces the real webcam so no physical device is opened.
"""

import os
import sqlite3
import sys
import tempfile
import time
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from tests.test_api import AUTH, TEST_ORIGIN, ApiTestCase, _jpeg_data_url  # noqa: E402  (sets test env first)

from fastapi.testclient import TestClient  # noqa: E402

import app.main as main_module  # noqa: E402
from app.core.camera import FrameData, HealthStatus, JpegRingBuffer  # noqa: E402
from app.database import DatabaseManager  # noqa: E402
from app.main import app  # noqa: E402


class FakeCamera:
    instances: list["FakeCamera"] = []

    def __init__(self, src: int = 0, target_width: int = 640, target_height: int = 480, fps: int = 30,
                 evidence_seconds: float = 10.0, allow_synthetic: bool = False):
        self.src = src
        self.source_type = "webcam"
        self.running = False
        self.evidence = JpegRingBuffer(evidence_seconds)
        self._index = 0
        self._rng = np.random.default_rng(src)
        FakeCamera.instances.append(self)

    @property
    def is_running(self) -> bool:
        return self.running

    def start(self):
        self.running = True
        return self

    def stop(self):
        self.running = False

    def health_status(self) -> HealthStatus:
        return HealthStatus(True)

    def read(self) -> FrameData:
        self._index += 1
        image = self._rng.integers(0, 255, (240, 320, 3), dtype=np.uint8)
        return FrameData(self._index, time.monotonic(), image)


def _wait_for(predicate, timeout: float = 5.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.05)
    return predicate()


class CameraTestCase(ApiTestCase):
    def setUp(self):
        self._orig_camera_cls = main_module.CameraStream
        main_module.CameraStream = FakeCamera
        FakeCamera.instances.clear()

    def tearDown(self):
        main_module.stop_camera()
        main_module.CameraStream = self._orig_camera_cls

    def _connect(self, client: TestClient, mode: str):
        ticket = client.post("/api/ws/ticket", headers=AUTH).json()["ticket"]
        return client.websocket_connect(f"/ws/monitor?mode={mode}&ticket={ticket}", headers={"origin": TEST_ORIGIN})


class TestServerCameraLifecycle(CameraTestCase):
    def test_operator_stop_is_reported_and_camera_released_on_disconnect(self):
        with TestClient(app) as client:
            with self._connect(client, "server") as ws:
                first = ws.receive_json()
                self.assertTrue(first["cameraOk"])
                self.assertEqual(main_module.camera_viewers, 1)
                self.assertTrue(FakeCamera.instances[-1].running)

                self.assertEqual(client.post("/api/camera/stop", headers=AUTH).status_code, 200)
                codes = [(ws.receive_json().get("state") or {}).get("code") for _ in range(40)]
                self.assertIn("CAMERA_STOPPED", codes, "viewers must be told the camera is off")

            self.assertTrue(_wait_for(lambda: main_module.camera_viewers == 0))
            self.assertIsNone(main_module.camera_stream)

    def test_switching_to_browser_webcam_releases_server_camera(self):
        with TestClient(app) as client:
            with self._connect(client, "auto") as ws:
                ws.receive_json()
                server_cam = FakeCamera.instances[-1]
                self.assertTrue(server_cam.running)

                frame = _jpeg_data_url(64, 48)
                ws.send_json({"action": "frame", "image": frame})
                self.assertTrue(_wait_for(lambda: not server_cam.running))
                self.assertEqual(main_module.camera_viewers, 0)

    def test_browser_webcam_connection_does_not_keep_server_camera_open(self):
        with TestClient(app) as client:
            with self._connect(client, "client"):
                with self._connect(client, "server") as viewer:
                    viewer.receive_json()
                    self.assertEqual(main_module.camera_viewers, 1)
                # Server-camera viewer left; the browser-webcam client is still connected
                self.assertTrue(_wait_for(lambda: main_module.camera_stream is None))


class TestCameraSourceSwitching(CameraTestCase):
    def test_settings_camera_index_switches_running_camera_and_persists(self):
        with TestClient(app) as client:
            client.post("/api/camera/start", headers=AUTH)
            self.assertEqual(FakeCamera.instances[-1].src, main_module.camera_source)

            res = client.put("/api/settings", json={"camera_index": 2}, headers=AUTH)
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json()["camera_index"], 2)
            self.assertEqual(main_module.camera_source, 2)
            self.assertEqual(FakeCamera.instances[-1].src, 2)
            self.assertTrue(FakeCamera.instances[-1].running)
            self.assertFalse(FakeCamera.instances[0].running)

    def test_source_endpoint_persists_choice(self):
        with TestClient(app) as client:
            res = client.post("/api/camera/source", json={"source": 3}, headers=AUTH)
            self.assertEqual(res.status_code, 200)
            self.assertEqual(client.get("/api/settings", headers=AUTH).json()["camera_index"], 3)
            # Not running before -> switching must not open the camera
            self.assertIsNone(main_module.camera_stream)


class TestWebSocketSendSerialization(CameraTestCase):
    def test_pings_interleaved_with_stream_are_all_answered(self):
        with TestClient(app) as client:
            with self._connect(client, "server") as ws:
                for _ in range(10):
                    ws.send_json({"action": "ping"})
                pongs = 0
                for _ in range(80):
                    if ws.receive_json().get("action") == "pong":
                        pongs += 1
                    if pongs == 10:
                        break
                self.assertEqual(pongs, 10)


class TestLiveCalibration(CameraTestCase):
    def test_calibration_without_a_face_is_rejected_with_guidance(self):
        with TestClient(app) as client:
            with self._connect(client, "server") as ws:
                ws.receive_json()
                ws.send_json({"action": "calibrate", "profile_name": "Tài xế A"})
                progress_seen, result = False, None
                deadline = time.monotonic() + 15.0
                while time.monotonic() < deadline:
                    msg = ws.receive_json()
                    if (msg.get("calibration") or {}).get("status") == "collecting":
                        progress_seen = True
                    if msg.get("type") == "calibration":
                        result = msg
                        break
            self.assertTrue(progress_seen, "progress must be reported while collecting")
            self.assertIsNotNone(result)
            self.assertEqual(result["status"], "failed")
            self.assertIn("khuôn mặt", result["reason"])
            # Nothing stored or applied from an unusable recording
            self.assertIsNone(main_module.db.get_active_calibration())
            self.assertEqual(main_module.pose_zeros, (0.0, 0.0))


class TestEventTelemetrySeries(CameraTestCase):
    def setUp(self):
        super().setUp()
        from app.config import settings
        self._settings = settings
        self._orig = (settings.clip_pre_sec, settings.clip_post_sec)
        settings.clip_pre_sec, settings.clip_post_sec = 1.0, 0.5

    def tearDown(self):
        self._settings.clip_pre_sec, self._settings.clip_post_sec = self._orig
        super().tearDown()

    def test_real_curve_is_stored_around_the_event(self):
        with TestClient(app) as client:
            with self._connect(client, "server") as ws:
                deadline = time.monotonic() + 10.0
                while time.monotonic() < deadline:
                    if (ws.receive_json().get("state") or {}).get("code") == "NO_FACE":
                        break
                # keep the stream going through the post-roll so the window is complete
                end = time.monotonic() + 1.5
                while time.monotonic() < end:
                    ws.receive_json()

            event = None
            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline:
                events = client.get("/api/events", headers=AUTH).json()
                if events:
                    event = client.get(f"/api/events/{events[0]['id']}", headers=AUTH).json()
                    if event["telemetry_series"]:
                        break
                time.sleep(0.1)

        self.assertIsNotNone(event)
        self.assertEqual(event["event_type"], "NO_FACE")
        series = event["telemetry_series"]
        self.assertGreater(len(series), 5)
        offsets = [p["t_offset_ms"] for p in series]
        self.assertEqual(offsets, sorted(offsets))
        self.assertLess(offsets[0], 0, "pre-event samples must be included")
        self.assertGreater(offsets[-1], 0, "post-event samples must be included")
        # No face in the fake camera: values are missing, never a fake EAR of 0
        self.assertTrue(all(p["ear"] is None for p in series))
        self.assertIn("ear_threshold", event["metrics"])


class TestUtcTimestamps(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.path = os.path.join(self.tmp.name, "legacy.db")

    def tearDown(self):
        self.tmp.cleanup()

    def test_new_events_are_stored_in_utc_with_offset(self):
        db = DatabaseManager(self.path)
        event_id = db.log_safety_event("YAWN", "LOW", "x", {})
        self.assertTrue(db.get_event_by_id(event_id)["timestamp"].endswith("+00:00"))

    def test_legacy_local_timestamps_are_migrated_once(self):
        DatabaseManager(self.path)  # creates the schema
        conn = sqlite3.connect(self.path)
        with conn:
            conn.execute("PRAGMA user_version = 0")
            conn.execute(
                "INSERT INTO safety_events (timestamp, event_type, severity, reason) VALUES (?, ?, ?, ?)",
                ("2026-10-28T10:00:00", "YAWN", "LOW", "legacy"),
            )
        conn.close()

        db = DatabaseManager(self.path)  # runs the migration
        stored = db.get_events()[0]["timestamp"]
        self.assertTrue(stored.endswith("+00:00"), stored)
        from datetime import datetime
        expected = datetime.fromisoformat("2026-10-28T10:00:00").astimezone().isoformat()
        self.assertEqual(datetime.fromisoformat(stored), datetime.fromisoformat(expected))

        DatabaseManager(self.path)  # second start must not shift the time again
        self.assertEqual(db.get_events()[0]["timestamp"], stored)


if __name__ == "__main__":
    unittest.main()
