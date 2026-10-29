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
            episode_gap_sec=1.0,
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



class FakeClock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


class TestEpisodes(unittest.TestCase):
    """One event per continuous condition (prevents ~900 NO_FACE clips/hour on a parked car)."""

    def setUp(self):
        self.clock = FakeClock()
        self.fsm = SafetyFSM(no_face_duration=2.0, microsleep_duration=1.5, episode_gap_sec=3.0, clock=self.clock)

    def _absent(self):
        return self.fsm.update(driver_detected=False, ear=0.0, mar=0.0, yaw=0.0, pitch=0.0,
                               roll=0.0, perclos=0.0, phone_detected=False)

    def _attentive(self):
        return self.fsm.update(driver_detected=True, ear=0.32, mar=0.18, yaw=0.0, pitch=0.0,
                               roll=0.0, perclos=0.02, phone_detected=False)

    def _run(self, step_fn, seconds: float, dt: float = 0.1) -> list[dict]:
        results = []
        for _ in range(int(round(seconds / dt))):
            self.clock.t += dt
            results.append(step_fn())
        return results

    def test_long_absence_records_single_event(self):
        results = self._run(self._absent, seconds=600)  # 10 minutes with nobody in the seat
        triggered = [r for r in results if r["should_trigger_event"]]
        self.assertEqual(len(triggered), 1)
        self.assertEqual(triggered[0]["event_type"], "NO_FACE")

    def test_episode_closes_after_gap_and_can_reopen(self):
        self._run(self._absent, seconds=5)
        closing = self._run(self._attentive, seconds=3.5)
        closed = [r for r in closing if r["episode_closed"]]
        self.assertEqual(len(closed), 1)
        self.assertEqual(closed[0]["closed_episode_type"], "NO_FACE")

        reopened = [r for r in self._run(self._absent, seconds=5) if r["should_trigger_event"]]
        self.assertEqual(len(reopened), 1)

    def test_short_recovery_does_not_split_episode(self):
        self._run(self._absent, seconds=5)
        self._run(self._attentive, seconds=1.0)  # < episode_gap_sec
        again = [r for r in self._run(self._absent, seconds=5) if r["should_trigger_event"]]
        self.assertEqual(again, [])

    def test_camera_fault_is_one_episode(self):
        results = self._run(lambda: self.fsm.report_camera_fault("Mất tín hiệu"), seconds=60)
        self.assertEqual(results[0]["state"], "CAMERA_FAULT")
        self.assertEqual(sum(r["should_trigger_event"] for r in results), 1)
        self.assertEqual(results[0]["event_type"], "CAMERA_FAULT")

    def test_perclos_message_uses_configured_threshold(self):
        fsm = SafetyFSM(perclos_threshold=0.25, clock=self.clock)
        res = fsm.update(driver_detected=True, ear=0.3, mar=0.1, yaw=0, pitch=0, roll=0,
                         perclos=0.3, phone_detected=False)
        self.assertIn(">= 25%", res["reason"])


if __name__ == "__main__":
    unittest.main()
