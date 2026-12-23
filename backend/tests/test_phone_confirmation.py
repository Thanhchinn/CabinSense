"""
Phone use is raised only when the object detector confirms a phone near the driver's hand.
Regression for: raising / waving a hand next to the head was reported as "CELL PHONE".
"""

import os
import sys
import threading
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.core.pipeline import _phone_search  # noqa: E402
from app.cv.phone import (  # noqa: E402
    PHONE_WEIGHTS_PATH,
    PhoneBox,
    PhoneConfirmer,
    load_phone_detector,
    search_box_around,
)

FRAME = np.zeros((480, 640, 3), dtype=np.uint8)
SEARCH = (100.0, 100.0, 300.0, 300.0)


class FakeClock:
    def __init__(self):
        self.t = 0.0

    def __call__(self) -> float:
        return self.t


class FakeDetector:
    def __init__(self, phones: list[PhoneBox] | None = None):
        self.phones = phones or []
        self.calls = 0

    def detect(self, frame: np.ndarray, search_box) -> list[PhoneBox]:
        self.calls += 1
        return list(self.phones)


PHONE = PhoneBox((150.0, 150.0, 190.0, 230.0), 0.8)


class TestPhoneConfirmer(unittest.TestCase):
    def setUp(self):
        self.clock = FakeClock()

    def _run(self, confirmer: PhoneConfirmer, pose_cue: bool, seconds: float, fps: int = 10) -> list:
        out = []
        for _ in range(int(seconds * fps)):
            self.clock.t += 1 / fps
            out.append(confirmer.update(FRAME, pose_cue, SEARCH if pose_cue else None))
        return out

    def test_raised_hand_without_phone_is_not_phone_use(self):
        results = self._run(PhoneConfirmer(FakeDetector([]), self.clock), pose_cue=True, seconds=5)
        self.assertTrue(all(r is None for r in results))

    def test_phone_seen_near_hand_is_confirmed(self):
        results = self._run(PhoneConfirmer(FakeDetector([PHONE]), self.clock), pose_cue=True, seconds=2)
        self.assertEqual(results[-1], PHONE)

    def test_phone_on_seat_without_pose_cue_is_ignored(self):
        detector = FakeDetector([PHONE])
        results = self._run(PhoneConfirmer(detector, self.clock), pose_cue=False, seconds=2)
        self.assertTrue(all(r is None for r in results))
        self.assertEqual(detector.calls, 0, "detector must not run during normal driving")

    def test_brief_occlusion_keeps_confirmation(self):
        detector = FakeDetector([PHONE])
        confirmer = PhoneConfirmer(detector, self.clock, memory_sec=1.0)
        self._run(confirmer, pose_cue=True, seconds=1)
        detector.phones = []  # hand covers the phone for 0.5 s
        self.assertEqual(self._run(confirmer, pose_cue=True, seconds=0.5)[-1], PHONE)
        self.assertIsNone(self._run(confirmer, pose_cue=True, seconds=1.0)[-1])

    def test_detector_is_rate_limited(self):
        detector = FakeDetector([])
        self._run(PhoneConfirmer(detector, self.clock, check_interval_sec=0.2), pose_cue=True, seconds=2, fps=30)
        self.assertLessEqual(detector.calls, 11)

    def test_no_detector_never_raises_phone_use(self):
        results = self._run(PhoneConfirmer(None, self.clock), pose_cue=True, seconds=2)
        self.assertTrue(all(r is None for r in results))


class TestSearchRegion(unittest.TestCase):
    def _driver(self, phone_bbox=None, pose_flag=False):
        keypoints = [{"name": n, "x": 0.0, "y": 0.0, "confidence": 0.0} for n in ("left_wrist", "right_wrist")]
        keypoints[1].update(x=500.0, y=200.0, confidence=0.9)
        return {"bbox": [300.0, 50.0, 640.0, 480.0], "keypoints": keypoints,
                "phoneDetected": pose_flag, "phoneBbox": phone_bbox}

    def test_no_driver_or_no_cue(self):
        self.assertEqual(_phone_search(None, FRAME.shape), (False, None))
        self.assertEqual(_phone_search(self._driver(), FRAME.shape), (False, None))

    def test_region_centered_on_hand_and_clipped(self):
        cue, box = _phone_search(self._driver(phone_bbox=[600.0, 160.0, 650.0, 240.0]), FRAME.shape)
        self.assertTrue(cue)
        self.assertEqual(box[2], 640.0)  # clipped to frame width
        self.assertLess(box[0], 625.0)

    def test_region_falls_back_to_most_visible_wrist(self):
        cue, box = _phone_search(self._driver(pose_flag=True), FRAME.shape)
        self.assertTrue(cue)
        self.assertAlmostEqual((box[0] + box[2]) / 2, 500.0, delta=60)

    def test_search_box_size(self):
        box = search_box_around((320.0, 240.0), 200.0, FRAME.shape)
        self.assertEqual(box, (220.0, 140.0, 420.0, 340.0))


@unittest.skipUnless(os.path.exists(PHONE_WEIGHTS_PATH), "yolo11n.pt not present")
class TestRealDetector(unittest.TestCase):
    def test_loads_with_checksum_and_finds_nothing_on_empty_frame(self):
        detector = load_phone_detector(threading.Lock())
        self.assertIsNotNone(detector)
        self.assertEqual(detector.detect(np.full((480, 640, 3), 128, np.uint8), (0, 0, 640, 480)), [])


if __name__ == "__main__":
    unittest.main()
