"""
Deterministic Integration Tests for FastAPI REST Endpoints & access control
Uses FastAPI TestClient without physical camera hardware and a throwaway SQLite DB.
"""

import base64
import io
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

TEST_TOKEN = "test-token-123"
TEST_ORIGIN = "http://localhost:3000"
os.environ["API_TOKEN"] = TEST_TOKEN
os.environ["ALLOWED_ORIGINS"] = TEST_ORIGIN

from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image  # noqa: E402
from starlette.websockets import WebSocketDisconnect  # noqa: E402

import app.main as main_module  # noqa: E402
from app.config import settings  # noqa: E402
from app.database import DatabaseManager  # noqa: E402
from app.main import app, decode_client_frame  # noqa: E402
from app.security import sign_media_url  # noqa: E402

AUTH = {"Authorization": f"Bearer {TEST_TOKEN}"}


def _jpeg_data_url(width: int, height: int, fmt: str = "JPEG") -> str:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), (40, 40, 40)).save(buf, format=fmt)
    mime = "jpeg" if fmt == "JPEG" else fmt.lower()
    return f"data:image/{mime};base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class ApiTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Never touch the real data/cabinguard.db
        # ignore_cleanup_errors: DatabaseManager does not close its sqlite connections (Windows file lock)
        cls._tmpdir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls._orig_db = main_module.db
        main_module.db = DatabaseManager(os.path.join(cls._tmpdir.name, "test.db"))
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        main_module.db = cls._orig_db
        cls._tmpdir.cleanup()


class TestFastAPIRoutes(ApiTestCase):
    def test_health_check_is_public_and_minimal(self):
        res = self.client.get("/health")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"status": "online"})

    def test_system_status(self):
        res = self.client.get("/api/system/status", headers=AUTH)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["status"], "online")
        self.assertEqual(data["model"], "YOLOv11n-Pose (2.9M params)")

    def test_get_settings(self):
        res = self.client.get("/api/settings", headers=AUTH)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("ear_threshold", data)
        self.assertGreater(data["ear_threshold"], 0.0)

    def test_update_settings(self):
        payload = {"ear_threshold": 0.24, "microsleep_sec": 1.6}
        res = self.client.put("/api/settings", json=payload, headers=AUTH)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["ear_threshold"], 0.24)
        self.assertEqual(data["microsleep_sec"], 1.6)

    def test_list_events(self):
        res = self.client.get("/api/events?limit=10&offset=0", headers=AUTH)
        self.assertEqual(res.status_code, 200)
        self.assertIsInstance(res.json(), list)

    def test_event_has_signed_media_urls(self):
        event_id = main_module.db.log_safety_event(
            event_type="YAWN", severity="LOW", reason="test", metrics={},
            video_clip_path="/data/events/abc123.mp4", snapshot_path="/data/snapshots/abc123.jpg",
        )
        data = self.client.get(f"/api/events/{event_id}", headers=AUTH).json()
        self.assertTrue(data["snapshot_url"].startswith("/api/media/snapshots/abc123.jpg?exp="))
        self.assertIn("&sig=", data["video_clip_url"])

    def test_get_event_not_found(self):
        res = self.client.get("/api/events/999999", headers=AUTH)
        self.assertEqual(res.status_code, 404)
        self.assertIn("detail", res.json())

    def test_apply_calibration(self):
        payload = {
            "profile_name": "Test Driver",
            "baseline_ear": 0.32,
            "baseline_mar": 0.18,
            "baseline_yaw": -1.2,
            "baseline_pitch": 2.1,
        }
        res = self.client.post("/api/calibration/apply", json=payload, headers=AUTH)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["status"], "success")
        self.assertIn("active_thresholds", data)

    def test_camera_stop(self):
        res = self.client.post("/api/camera/stop", headers=AUTH)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["status"], "stopped")


class TestStartup(ApiTestCase):
    def test_lifespan_starts_and_stops_cleanly(self):
        # `with` runs the lifespan (model load, FSM init) that plain TestClient(app) skips
        with TestClient(app) as client:
            self.assertEqual(client.get("/health").status_code, 200)


class TestAccessControl(ApiTestCase):
    def test_rest_requires_token(self):
        for method, path in [
            ("get", "/api/system/status"),
            ("get", "/api/settings"),
            ("put", "/api/settings"),
            ("get", "/api/events"),
            ("post", "/api/camera/start"),
            ("post", "/api/ws/ticket"),
        ]:
            res = getattr(self.client, method)(path)
            self.assertEqual(res.status_code, 401, f"{method.upper()} {path}")

    def test_wrong_token_rejected(self):
        res = self.client.get("/api/settings", headers={"Authorization": "Bearer wrong"})
        self.assertEqual(res.status_code, 401)

    def test_cors_does_not_allow_foreign_origin(self):
        res = self.client.get("/health", headers={"Origin": "https://evil.example"})
        self.assertNotIn("access-control-allow-origin", res.headers)

    def test_static_media_mount_removed(self):
        self.assertEqual(self.client.get("/data/snapshots/anything.jpg").status_code, 404)


class TestInputValidation(ApiTestCase):
    def test_camera_source_rejects_paths_and_urls(self):
        for source in ["rtsp://10.0.0.5/cam", "C:/secret/video.mp4", "http://169.254.169.254/", -1, 10]:
            res = self.client.post("/api/camera/source", json={"source": source}, headers=AUTH)
            self.assertEqual(res.status_code, 422, f"source={source!r}")

    def test_settings_out_of_range_rejected(self):
        for payload in [
            {"ear_threshold": 0},
            {"ear_threshold": -1},
            {"microsleep_sec": 999},
            {"perclos_threshold": 15.0},  # percent instead of ratio
            {"pitch_limit": -15},
            {"resolution": "99999x99999"},
        ]:
            res = self.client.put("/api/settings", json=payload, headers=AUTH)
            self.assertEqual(res.status_code, 422, str(payload))

    def test_calibration_out_of_range_rejected(self):
        payload = {"profile_name": "", "baseline_ear": 5, "baseline_mar": 0.18,
                   "baseline_yaw": 0, "baseline_pitch": 0}
        res = self.client.post("/api/calibration/apply", json=payload, headers=AUTH)
        self.assertEqual(res.status_code, 422)


class TestSignedMedia(ApiTestCase):
    def setUp(self):
        self.filename = "deadbeef0001.jpg"
        self.path = os.path.join(main_module.SNAPSHOTS_DIR, self.filename)
        with open(self.path, "wb") as f:
            f.write(b"\xff\xd8\xff\xd9")

    def tearDown(self):
        os.remove(self.path)

    def test_valid_signature_serves_file(self):
        res = self.client.get(sign_media_url("snapshots", self.filename))
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers["cache-control"], "private, no-store")

    def test_tampered_or_missing_signature_rejected(self):
        url = sign_media_url("snapshots", self.filename)
        self.assertEqual(self.client.get(url[:-1] + ("0" if url[-1] != "0" else "1")).status_code, 403)
        self.assertEqual(self.client.get(f"/api/media/snapshots/{self.filename}").status_code, 422)
        # Signature for one file cannot be reused for another
        other = sign_media_url("snapshots", "other.jpg").replace("other.jpg", self.filename)
        self.assertEqual(self.client.get(other).status_code, 403)

    def test_expired_signature_rejected(self):
        url = sign_media_url("snapshots", self.filename)
        expired = url.split("?")[0] + "?exp=1&sig=" + "0" * 64
        self.assertEqual(self.client.get(expired).status_code, 403)


class TestWebSocketGuard(ApiTestCase):
    def _ticket(self) -> str:
        return self.client.post("/api/ws/ticket", headers=AUTH).json()["ticket"]

    def test_rejects_without_ticket(self):
        with self.assertRaises(WebSocketDisconnect):
            with self.client.websocket_connect("/ws/monitor?mode=client", headers={"origin": TEST_ORIGIN}):
                pass

    def test_rejects_foreign_origin(self):
        ticket = self._ticket()
        with self.assertRaises(WebSocketDisconnect):
            with self.client.websocket_connect(
                f"/ws/monitor?mode=client&ticket={ticket}", headers={"origin": "https://evil.example"}
            ):
                pass

    def test_accepts_valid_ticket_once(self):
        ticket = self._ticket()
        with self.client.websocket_connect(
            f"/ws/monitor?mode=client&ticket={ticket}", headers={"origin": TEST_ORIGIN}
        ) as ws:
            ws.send_json({"action": "ping"})
            self.assertEqual(ws.receive_json(), {"action": "pong"})
        # Replaying the same ticket must fail
        with self.assertRaises(WebSocketDisconnect):
            with self.client.websocket_connect(
                f"/ws/monitor?mode=client&ticket={ticket}", headers={"origin": TEST_ORIGIN}
            ):
                pass


class TestFrameDecoding(unittest.TestCase):
    def test_valid_jpeg_decodes(self):
        frame = decode_client_frame(_jpeg_data_url(64, 48))
        self.assertIsNotNone(frame)
        self.assertEqual(frame.shape[:2], (48, 64))

    def test_oversized_frame_rejected_before_decode(self):
        original = settings.max_frame_pixels
        settings.max_frame_pixels = 64 * 48 - 1
        try:
            self.assertIsNone(decode_client_frame(_jpeg_data_url(64, 48)))
        finally:
            settings.max_frame_pixels = original

    def test_non_jpeg_and_garbage_rejected(self):
        self.assertIsNone(decode_client_frame(_jpeg_data_url(16, 16, fmt="PNG")))
        self.assertIsNone(decode_client_frame("data:image/jpeg;base64,!!!not-base64!!!"))
        self.assertIsNone(decode_client_frame("data:image/jpeg;base64," + base64.b64encode(b"hello").decode()))


if __name__ == "__main__":
    unittest.main()
