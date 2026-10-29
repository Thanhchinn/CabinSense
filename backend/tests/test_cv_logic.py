"""
Computer-vision logic without camera or model weights:
- head-pose sign convention (synthetic 3D face projected through a pinhole camera)
- FSM head-down distraction, PERCLOS warm-up / time weighting / reset
- calibration maths, driver-face selection, single-driver assignment in OMS
"""

import os
import sys
import unittest

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.core.calibration import (  # noqa: E402
    CalibrationError,
    CalibrationSample,
    compute_calibration,
    personal_ear_threshold,
)
from app.core.fsm import SafetyFSM  # noqa: E402
from app.cv.dms import FACE_3D_MODEL, PerclosTracker, select_driver_face, solve_head_pose_pnp  # noqa: E402
from app.cv.oms import OccupantAnalyzer  # noqa: E402

W, H = 640, 480
CAMERA = np.array([[W, 0, W / 2], [0, W, H / 2], [0, 0, 1]], dtype=np.float64)
HEAD_CENTER = np.array([0.0, 20.0, 90.0])  # rotation pivot inside the head, behind the nose


def project_face(nod_down_deg: float = 0.0, turn_deg: float = 0.0) -> list[tuple[float, float]]:
    """Image points of the 6-point face model; camera axes: x right, y DOWN, z forward."""
    rx, ry = np.radians(nod_down_deg), np.radians(turn_deg)
    rot_x = np.array([[1, 0, 0], [0, np.cos(rx), -np.sin(rx)], [0, np.sin(rx), np.cos(rx)]])
    rot_y = np.array([[np.cos(ry), 0, np.sin(ry)], [0, 1, 0], [-np.sin(ry), 0, np.cos(ry)]])
    points = (rot_y @ rot_x @ (FACE_3D_MODEL - HEAD_CENTER).T).T + HEAD_CENTER + np.array([0, 0, 600.0])
    image, _ = cv2.projectPoints(points, np.zeros(3), np.zeros(3), CAMERA, np.zeros(4))
    return [tuple(p) for p in image.reshape(-1, 2)]


class FakeClock:
    def __init__(self):
        self.t = 100.0

    def __call__(self) -> float:
        return self.t


class TestHeadPoseConvention(unittest.TestCase):
    def test_head_down_is_negative_pitch(self):
        _, pitch, _ = solve_head_pose_pnp(project_face(nod_down_deg=25), W, H)
        self.assertAlmostEqual(pitch, -25.0, delta=1.0)

    def test_head_up_is_positive_pitch(self):
        _, pitch, _ = solve_head_pose_pnp(project_face(nod_down_deg=-25), W, H)
        self.assertAlmostEqual(pitch, 25.0, delta=1.0)

    def test_yaw_magnitude_and_symmetry(self):
        yaw_a, _, _ = solve_head_pose_pnp(project_face(turn_deg=30), W, H)
        yaw_b, _, _ = solve_head_pose_pnp(project_face(turn_deg=-30), W, H)
        self.assertAlmostEqual(abs(yaw_a), 30.0, delta=1.0)
        self.assertAlmostEqual(yaw_a, -yaw_b, delta=0.5)

    def test_calibration_zero_removes_mounting_offset(self):
        # Camera mounted so that looking at the road reads as 10 deg down
        _, pitch, _ = solve_head_pose_pnp(project_face(nod_down_deg=10), W, H, calib_pitch_zero=-10.0)
        self.assertAlmostEqual(pitch, 0.0, delta=1.0)


class TestFsmHeadDown(unittest.TestCase):
    def _run(self, pitch: float, seconds: float = 2.0) -> list[dict]:
        clock = FakeClock()
        fsm = SafetyFSM(pitch_down_threshold=18.0, distraction_duration=1.5, clock=clock)
        out = []
        for _ in range(int(seconds / 0.1)):
            clock.t += 0.1
            out.append(fsm.update(driver_detected=True, ear=0.3, mar=0.1, yaw=0.0, pitch=pitch,
                                  roll=0.0, perclos=0.0, phone_detected=False))
        return out

    def test_looking_down_at_phone_is_distraction(self):
        triggered = [r["event_type"] for r in self._run(pitch=-30.0) if r["should_trigger_event"]]
        self.assertEqual(triggered, ["DISTRACTION"])

    def test_looking_up_is_not_distraction(self):
        self.assertTrue(all(r["state"] == "SAFE" for r in self._run(pitch=30.0)))


class TestPerclos(unittest.TestCase):
    def _feed(self, tracker: PerclosTracker, t0: float, seconds: float, fps: float, closed_until: float = -1.0):
        t, ratio = t0, 0.0
        for i in range(int(seconds * fps)):
            t = t0 + i / fps
            ratio = tracker.update(t, 0.10 if t - t0 < closed_until else 0.32, ear_thresh=0.22)
        return t, ratio

    def test_not_ready_during_warmup(self):
        tracker = PerclosTracker(window_seconds=60, warmup_seconds=30)
        _, ratio = self._feed(tracker, 0.0, seconds=2.0, fps=30, closed_until=1.0)
        self.assertFalse(tracker.ready, "a couple of blinks at start must not be judged")
        self.assertGreater(ratio, 0.3)  # raw value is high, which is exactly why it is gated

    def test_time_weighted_across_frame_rates(self):
        tracker = PerclosTracker(window_seconds=60, warmup_seconds=30)
        # 30 s at 30 FPS with eyes closed for 12 s, then 30 s at 10 FPS with eyes open
        t, _ = self._feed(tracker, 0.0, seconds=30, fps=30, closed_until=12.0)
        _, ratio = self._feed(tracker, t + 0.1, seconds=30, fps=10)
        self.assertTrue(tracker.ready)
        # 12 s of 60 s closed = 0.20 (frame counting would give 360 / 1200 = 0.30)
        self.assertAlmostEqual(ratio, 0.20, delta=0.01)

    def test_resets_after_long_absence(self):
        tracker = PerclosTracker(window_seconds=60, warmup_seconds=30, reset_after_absence_sec=10)
        t, _ = self._feed(tracker, 0.0, seconds=40, fps=10)
        self.assertTrue(tracker.ready)
        tracker.update(t + 15.0, 0.32)  # face lost for 15 s: maybe another driver
        self.assertFalse(tracker.ready)

    def test_long_gaps_are_capped(self):
        tracker = PerclosTracker(window_seconds=60, warmup_seconds=30, max_sample_gap_sec=0.5)
        for i in range(10):
            tracker.update(i * 2.0, 0.32)  # one frame every 2 s
        self.assertAlmostEqual(tracker.observed_seconds, 9 * 0.5)


def _samples(n: int = 150, ear: float = 0.30, yaw: float = 0.0, pitch: float = 0.0, face_every: int = 1,
             jitter: float = 0.5) -> list[CalibrationSample]:
    rng = np.random.default_rng(0)
    out = []
    for i in range(n):
        blink = i % 30 == 0
        out.append(CalibrationSample(
            face_detected=(i % face_every == 0),
            ear=0.08 if blink else ear + rng.normal(0, 0.005),
            mar=0.05,
            yaw=yaw + rng.normal(0, jitter),
            pitch=pitch + rng.normal(0, jitter),
        ))
    return out


class TestCalibration(unittest.TestCase):
    def test_threshold_formula_matches_spec(self):
        self.assertEqual(personal_ear_threshold(0.30), 0.225)
        self.assertEqual(personal_ear_threshold(0.18), 0.16)  # clamped low
        self.assertEqual(personal_ear_threshold(0.45), 0.28)  # clamped high

    def test_blinks_are_filtered_from_baseline(self):
        result = compute_calibration(_samples(ear=0.30))
        self.assertAlmostEqual(result.ear_baseline, 0.30, delta=0.01)
        self.assertEqual(result.ear_threshold, personal_ear_threshold(result.ear_baseline))

    def test_pose_zeros_accumulate_on_previous_calibration(self):
        result = compute_calibration(_samples(yaw=4.0, pitch=-3.0), current_zeros=(10.0, -5.0))
        self.assertAlmostEqual(result.yaw_zero, 14.0, delta=0.5)
        self.assertAlmostEqual(result.pitch_zero, -8.0, delta=0.5)

    def test_rejects_unusable_recordings(self):
        cases = {
            "too few samples": _samples(n=10),
            "face missing": _samples(face_every=3),
            "head moving": _samples(jitter=15.0),
            "looking away": _samples(yaw=50.0),
            "eyes implausible": _samples(ear=0.05),
        }
        for label, samples in cases.items():
            with self.subTest(label), self.assertRaises(CalibrationError):
                compute_calibration(samples)


def _face(cx: float, cy: float, size: float) -> list[tuple[float, float]]:
    h = size / 2
    return [(cx - h, cy - h), (cx + h, cy + h), (cx, cy)]


class TestDriverFaceSelection(unittest.TestCase):
    def test_largest_face_without_roi(self):
        self.assertEqual(select_driver_face([_face(0.7, 0.4, 0.10), _face(0.3, 0.4, 0.25)], None), 1)

    def test_roi_excludes_bigger_passenger_face(self):
        faces = [_face(0.75, 0.4, 0.30), _face(0.30, 0.4, 0.20)]  # passenger leaning toward the camera
        self.assertEqual(select_driver_face(faces, (0.0, 0.0, 0.55, 1.0)), 1)

    def test_no_face_in_roi(self):
        self.assertIsNone(select_driver_face([_face(0.8, 0.4, 0.2)], (0.0, 0.0, 0.5, 1.0)))
        self.assertIsNone(select_driver_face([], None))


def _person(x1: float, y1: float, x2: float, y2: float) -> dict:
    return {"bbox": [x1, y1, x2, y2], "keypoints": np.zeros((17, 3))}


class TestSingleDriver(unittest.TestCase):
    def test_face_hint_picks_driver_body_and_only_one_driver(self):
        # Two people in the front row (both lower half): the passenger body is larger
        dets = [_person(20, 230, 250, 480), _person(300, 200, 640, 480)]
        occupants = OccupantAnalyzer().analyze_persons(dets, W, H, driver_hint=(130.0, 300.0))
        roles = {tuple(o["bbox"]): o["role"] for o in occupants}
        self.assertEqual(roles[(20.0, 230.0, 250.0, 480.0)], "driver")
        self.assertEqual([o["role"] for o in occupants].count("driver"), 1)

    def test_without_hint_largest_body_in_roi(self):
        dets = [_person(20, 230, 250, 480), _person(300, 200, 640, 480)]
        occupants = OccupantAnalyzer(driver_roi=(0.0, 0.0, 0.5, 1.0)).analyze_persons(dets, W, H)
        driver = [o for o in occupants if o["role"] == "driver"]
        self.assertEqual(len(driver), 1)
        self.assertEqual(driver[0]["bbox"], [20.0, 230.0, 250.0, 480.0])

    def test_face_outside_every_body_means_no_driver_body(self):
        occupants = OccupantAnalyzer().analyze_persons([_person(300, 200, 640, 480)], W, H, driver_hint=(50.0, 50.0))
        self.assertNotIn("driver", [o["role"] for o in occupants])


if __name__ == "__main__":
    unittest.main()
