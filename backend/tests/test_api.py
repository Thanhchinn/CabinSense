"""
Deterministic Integration Tests for FastAPI REST Endpoints
Uses FastAPI TestClient without physical camera hardware.
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi.testclient import TestClient
from app.main import app


class TestFastAPIRoutes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    def test_health_check(self):
        res = self.client.get("/health")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["status"], "online")
        self.assertIn("camera_active", data)
        self.assertIn("fps", data)
        self.assertIn("latency_ms", data)
        self.assertIn("device", data)

    def test_system_status(self):
        res = self.client.get("/api/system/status")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["status"], "online")
        self.assertEqual(data["model"], "YOLOv11n-Pose (2.9M params)")

    def test_get_settings(self):
        res = self.client.get("/api/settings")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("ear_threshold", data)
        self.assertIn("microsleep_sec", data)
        self.assertIn("yawn_mar_threshold", data)
        self.assertGreater(data["ear_threshold"], 0.0)

    def test_update_settings(self):
        # Update EAR threshold
        payload = {"ear_threshold": 0.24, "microsleep_sec": 1.6}
        res = self.client.put("/api/settings", json=payload)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["ear_threshold"], 0.24)
        self.assertEqual(data["microsleep_sec"], 1.6)

        # Restore baseline
        self.client.put("/api/settings", json={"ear_threshold": 0.22, "microsleep_sec": 1.5})

    def test_list_events(self):
        res = self.client.get("/api/events?limit=10&offset=0")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIsInstance(data, list)

    def test_get_event_not_found(self):
        res = self.client.get("/api/events/999999")
        self.assertEqual(res.status_code, 404)
        data = res.json()
        self.assertIn("detail", data)

    def test_apply_calibration(self):
        payload = {
            "profile_name": "Test Driver",
            "baseline_ear": 0.32,
            "baseline_mar": 0.18,
            "baseline_yaw": -1.2,
            "baseline_pitch": 2.1,
        }
        res = self.client.post("/api/calibration/apply", json=payload)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["status"], "success")
        self.assertIn("profile_id", data)
        self.assertIn("active_thresholds", data)

    def test_camera_stop(self):
        res = self.client.post("/api/camera/stop")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["status"], "stopped")


if __name__ == "__main__":
    unittest.main()
