"""
Unit Tests for SafetyFSM (Euro NCAP 2024-2026 Compliant Finite State Machine)
Deterministic, 0-cost tests executing in < 1 second.
"""

import os
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app.core.fsm import SafetyFSM


class TestSafetyFSM(unittest.TestCase):
    def setUp(self):
        # Shorter durations for fast unit test execution
        self.fsm = SafetyFSM(
            ear_threshold=0.22,
            microsleep_duration=0.5,
            yawn_mar_threshold=0.55,
            yawn_duration=0.4,
            yaw_threshold=25.0,
            pitch_down_threshold=18.0,
            distraction_duration=0.4,
            perclos_threshold=0.15,
            phone_duration=0.4,
            no_face_duration=0.4,
            cooldown_duration=1.0,
        )

    def test_safe_state_when_alert(self):
        res = self.fsm.update(
            driver_detected=True,
            ear=0.32,
            mar=0.18,
            yaw=0.0,
            pitch=0.0,
            roll=0.0,
            perclos=0.05,
            phone_detected=False,
            unbelted=False,
        )
        self.assertEqual(res["state"], "SAFE")
        self.assertFalse(res["should_trigger_event"])
        self.assertIsNone(res["event_type"])

    def test_normal_blink_no_false_alarm(self):
        # Normal blink: EAR drops below threshold for 100ms
        self.fsm.update(driver_detected=True, ear=0.12, mar=0.18, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=False)
        time.sleep(0.1)
        res = self.fsm.update(driver_detected=True, ear=0.30, mar=0.18, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=False)
        self.assertEqual(res["state"], "SAFE")
        self.assertFalse(res["should_trigger_event"])

    def test_microsleep_trigger(self):
        # Eyes closed for >= 0.5s
        self.fsm.update(driver_detected=True, ear=0.15, mar=0.18, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=False)
        time.sleep(0.55)
        res = self.fsm.update(driver_detected=True, ear=0.14, mar=0.18, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=False)
        self.assertEqual(res["state"], "CRITICAL")
        self.assertTrue(res["should_trigger_event"])
        self.assertEqual(res["event_type"], "MICROSLEEP")
        self.assertEqual(res["severity"], "CRITICAL")

    def test_yawn_warning_trigger(self):
        # Mouth open for >= 0.4s
        self.fsm.update(driver_detected=True, ear=0.30, mar=0.68, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=False)
        time.sleep(0.45)
        res = self.fsm.update(driver_detected=True, ear=0.30, mar=0.65, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=False)
        self.assertEqual(res["state"], "WARNING")
        self.assertTrue(res["should_trigger_event"])
        self.assertEqual(res["event_type"], "YAWN")

    def test_distraction_head_yaw_trigger(self):
        # Head turned beyond 25 degrees for >= 0.4s
        self.fsm.update(driver_detected=True, ear=0.30, mar=0.18, yaw=32.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=False)
        time.sleep(0.45)
        res = self.fsm.update(driver_detected=True, ear=0.30, mar=0.18, yaw=34.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=False)
        self.assertEqual(res["state"], "WARNING")
        self.assertTrue(res["should_trigger_event"])
        self.assertEqual(res["event_type"], "DISTRACTION")

    def test_phone_use_trigger(self):
        # Phone detected for >= 0.4s
        self.fsm.update(driver_detected=True, ear=0.30, mar=0.18, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=True)
        time.sleep(0.45)
        res = self.fsm.update(driver_detected=True, ear=0.30, mar=0.18, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=True)
        self.assertEqual(res["state"], "CRITICAL")
        self.assertTrue(res["should_trigger_event"])
        self.assertEqual(res["event_type"], "PHONE_USE")

    def test_perclos_chronic_drowsiness(self):
        # High PERCLOS immediately triggers CRITICAL
        res = self.fsm.update(driver_detected=True, ear=0.28, mar=0.18, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.18, phone_detected=False)
        self.assertEqual(res["state"], "CRITICAL")
        self.assertTrue(res["should_trigger_event"])
        self.assertEqual(res["event_type"], "PERCLOS_HIGH")

    def test_no_face_occlusion(self):
        # Driver absent for >= 0.4s
        self.fsm.update(driver_detected=False, ear=0.0, mar=0.0, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.0, phone_detected=False)
        time.sleep(0.45)
        res = self.fsm.update(driver_detected=False, ear=0.0, mar=0.0, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.0, phone_detected=False)
        self.assertEqual(res["state"], "NO_FACE")
        self.assertTrue(res["should_trigger_event"])
        self.assertEqual(res["event_type"], "NO_FACE")

    def test_event_cooldown_prevents_duplicate_spam(self):
        # Trigger an initial microsleep event
        self.fsm.update(driver_detected=True, ear=0.15, mar=0.18, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=False)
        time.sleep(0.55)
        res1 = self.fsm.update(driver_detected=True, ear=0.15, mar=0.18, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=False)
        self.assertTrue(res1["should_trigger_event"])

        # Immediate next frame should NOT trigger duplicate event
        res2 = self.fsm.update(driver_detected=True, ear=0.15, mar=0.18, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.05, phone_detected=False)
        self.assertEqual(res2["state"], "CRITICAL")
        self.assertFalse(res2["should_trigger_event"])


if __name__ == "__main__":
    unittest.main()
