"""
Unit Tests for Seatbelt Detection and Biomechanical Phone Usage Detection in CabinSense OMS.
Deterministic, 0-cost tests executing in < 1 second without GPU dependencies.
"""

import os
import sys
import time
import unittest
import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app.cv.oms import OccupantAnalyzer
from app.core.fsm import SafetyFSM


def _create_mock_keypoints(
    l_shoulder: tuple[float, float] = (200.0, 150.0),
    r_shoulder: tuple[float, float] = (350.0, 150.0),
    l_hip: tuple[float, float] = (220.0, 380.0),
    r_hip: tuple[float, float] = (330.0, 380.0),
    r_ear: tuple[float, float] = (330.0, 90.0),
    l_ear: tuple[float, float] = (220.0, 90.0),
    nose: tuple[float, float] = (275.0, 100.0),
    r_elbow: tuple[float, float] = (380.0, 240.0),
    l_elbow: tuple[float, float] = (170.0, 240.0),
    r_wrist: tuple[float, float] = (360.0, 320.0),
    l_wrist: tuple[float, float] = (190.0, 320.0),
    default_conf: float = 0.9,
) -> np.ndarray:
    """Helper to generate standard 17 COCO keypoints array (17, 3)."""
    kpts = np.zeros((17, 3), dtype=np.float32)
    kpts[:, 2] = default_conf

    kpts[0, :2] = nose
    kpts[3, :2] = l_ear
    kpts[4, :2] = r_ear
    kpts[5, :2] = l_shoulder
    kpts[6, :2] = r_shoulder
    kpts[7, :2] = l_elbow
    kpts[8, :2] = r_elbow
    kpts[9, :2] = l_wrist
    kpts[10, :2] = r_wrist
    kpts[11, :2] = l_hip
    kpts[12, :2] = r_hip

    return kpts


class TestSeatbeltDetection(unittest.TestCase):
    def setUp(self):
        self.oms = OccupantAnalyzer()

    def test_seatbelt_fastened_with_synthetic_strap(self):
        """Driver with dark diagonal strap from left shoulder (kpt 5) to right hip (kpt 12)."""
        # Light shirt background (gray 180)
        frame = np.full((480, 640, 3), 180, dtype=np.uint8)
        # Draw dark seatbelt strap (color 20, thickness 16px)
        cv2.line(frame, (200, 150), (330, 380), (20, 20, 20), 16)

        kpts = _create_mock_keypoints(
            l_shoulder=(200.0, 150.0),
            r_hip=(330.0, 380.0),
        )

        # Feed frame through OMS seatbelt estimator
        result = None
        for _ in range(4):  # Allow smoothing filter to settle
            result = self.oms._estimate_seatbelt(kpts, role="driver", frame=frame)

        self.assertTrue(result, "Seatbelt should be detected as fastened when dark diagonal strap is present.")

    def test_seatbelt_unbelted_with_plain_shirt(self):
        """Driver wearing plain shirt without diagonal strap should be detected as unbelted."""
        # Plain uniform frame (no dark strap)
        frame = np.full((480, 640, 3), 180, dtype=np.uint8)

        kpts = _create_mock_keypoints(
            l_shoulder=(200.0, 150.0),
            r_hip=(330.0, 380.0),
        )

        result = None
        for _ in range(4):
            result = self.oms._estimate_seatbelt(kpts, role="driver", frame=frame)

        self.assertFalse(result, "Seatbelt should be detected as unbelted when no strap contrast exists.")

    def test_seatbelt_front_passenger_geometry(self):
        """Front passenger strap extends from right shoulder (kpt 6) to left hip (kpt 11)."""
        frame = np.full((480, 640, 3), 190, dtype=np.uint8)
        # Passenger seatbelt: right shoulder (350, 150) -> left hip (220, 380)
        cv2.line(frame, (350, 150), (220, 380), (30, 30, 30), 16)

        kpts = _create_mock_keypoints(
            r_shoulder=(350.0, 150.0),
            l_hip=(220.0, 380.0),
        )

        result = None
        for _ in range(4):
            result = self.oms._estimate_seatbelt(kpts, role="front_passenger", frame=frame)

        self.assertTrue(result, "Front passenger seatbelt should be detected along right-to-left diagonal.")

    def test_seatbelt_occluded_returns_none(self):
        """When torso keypoints have low confidence, estimation safely returns None."""
        frame = np.full((480, 640, 3), 180, dtype=np.uint8)
        kpts = _create_mock_keypoints()
        kpts[5, 2] = 0.1  # Low confidence on shoulder

        result = self.oms._estimate_seatbelt(kpts, role="driver", frame=frame)
        self.assertIsNone(result, "Occluded torso keypoints must return None instead of guessing.")


class TestPhoneUsageDetection(unittest.TestCase):
    def setUp(self):
        self.oms = OccupantAnalyzer()

    def test_normal_driving_posture_no_phone(self):
        """Normal driving posture with hands at 9-and-3 on steering wheel."""
        kpts = _create_mock_keypoints(
            r_wrist=(360.0, 320.0),
            l_wrist=(190.0, 320.0),
            r_ear=(330.0, 90.0),
            l_ear=(220.0, 90.0),
        )

        detected, conf, bbox = self.oms._detect_phone_usage(kpts, role="driver")
        self.assertFalse(detected)
        self.assertEqual(bbox, None)

    def test_hand_to_right_ear_detection(self):
        """Driver holding phone to right ear with raised forearm."""
        # Right wrist placed at ear position, elbow below wrist
        kpts = _create_mock_keypoints(
            r_ear=(330.0, 90.0),
            r_wrist=(332.0, 95.0),    # right next to ear
            r_elbow=(360.0, 200.0),   # forearm raised (elbow_y > wrist_y)
        )

        # Step through hysteresis frames to confirm detection
        detected = False
        bbox = None
        for _ in range(5):
            detected, conf, bbox = self.oms._detect_phone_usage(kpts, role="driver")

        self.assertTrue(detected, "Hand-to-ear posture must be flagged as phone usage.")
        self.assertIsNotNone(bbox, "Bounding box must be provided around the active hand.")
        self.assertEqual(len(bbox), 4)

    def test_two_hand_texting_detection(self):
        """Driver holding phone with both hands in front of chest (texting)."""
        # Both wrists close together at chest level (y=240)
        kpts = _create_mock_keypoints(
            l_shoulder=(200.0, 150.0),
            r_shoulder=(350.0, 150.0),
            l_wrist=(265.0, 240.0),
            r_wrist=(285.0, 240.0),
        )

        detected = False
        bbox = None
        for _ in range(5):
            detected, conf, bbox = self.oms._detect_phone_usage(kpts, role="driver")

        self.assertTrue(detected, "Two-hand texting posture must be detected.")
        self.assertIsNotNone(bbox)


class TestFSMSeatbeltIntegration(unittest.TestCase):
    def setUp(self):
        self.fsm = SafetyFSM(unbelted_duration=0.3)  # Fast test duration

    def test_unbelted_triggers_warning_after_duration(self):
        """FSM must transition to WARNING with UNBELTED event when unbelted for >= 0.3s."""
        # Initial frame unbelted
        res1 = self.fsm.update(
            driver_detected=True,
            ear=0.30,
            mar=0.15,
            yaw=0.0,
            pitch=0.0,
            roll=0.0,
            perclos=0.02,
            phone_detected=False,
            unbelted=True,
        )
        self.assertFalse(res1["should_trigger_event"])

        time.sleep(0.35)

        # Next frame after duration elapsed
        res2 = self.fsm.update(
            driver_detected=True,
            ear=0.30,
            mar=0.15,
            yaw=0.0,
            pitch=0.0,
            roll=0.0,
            perclos=0.02,
            phone_detected=False,
            unbelted=True,
        )
        self.assertTrue(res2["should_trigger_event"])
        self.assertEqual(res2["state"], "WARNING")
        self.assertEqual(res2["event_type"], "UNBELTED")

    def test_buckling_up_clears_unbelted_state(self):
        """Fastening seatbelt returns FSM to SAFE state."""
        self.fsm.update(driver_detected=True, ear=0.30, mar=0.15, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.02, phone_detected=False, unbelted=True)
        time.sleep(0.35)
        res_warn = self.fsm.update(driver_detected=True, ear=0.30, mar=0.15, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.02, phone_detected=False, unbelted=True)
        self.assertEqual(res_warn["state"], "WARNING")

        # Driver buckles seatbelt
        res_safe = self.fsm.update(driver_detected=True, ear=0.30, mar=0.15, yaw=0.0, pitch=0.0, roll=0.0, perclos=0.02, phone_detected=False, unbelted=False)
        self.assertEqual(res_safe["state"], "SAFE")


if __name__ == "__main__":
    unittest.main()
