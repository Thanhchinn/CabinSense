"""
Tests for the golden-video evaluation harness (evals/): event matching, label validation,
CLI exit codes and an end-to-end replay of a synthetic clip through the real pipeline.
"""

import json
import os
import sys
import tempfile
import threading
import unittest

import cv2
import numpy as np
from pydantic import ValidationError

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from evals.golden import (  # noqa: E402
    GOLDEN_DIR,
    ClipLabel,
    DetectedEvent,
    ExpectedEvent,
    load_labels,
    load_model,
    match_events,
    replay_clip,
    summarize,
)
from evals.run_eval import main as run_eval_main  # noqa: E402


def _exp(event_type: str, start: float, max_delay: float = 3.0) -> ExpectedEvent:
    return ExpectedEvent(type=event_type, start_sec=start, max_delay_sec=max_delay)


def _det(event_type: str, start: float) -> DetectedEvent:
    return DetectedEvent(event_type, start, start + 1.0)


class TestMatching(unittest.TestCase):
    def test_detection_inside_window_matches(self):
        result = match_events([_exp("MICROSLEEP", 5.0)], [_det("MICROSLEEP", 6.6)])
        self.assertEqual(len(result.matched), 1)
        self.assertEqual(result.missed, [])
        self.assertEqual(result.false_alarms, [])

    def test_too_late_is_missed_and_counted_as_false_alarm(self):
        result = match_events([_exp("MICROSLEEP", 5.0, max_delay=3.0)], [_det("MICROSLEEP", 9.0)])
        self.assertEqual(len(result.missed), 1)
        self.assertEqual(len(result.false_alarms), 1)

    def test_wrong_type_does_not_match(self):
        result = match_events([_exp("PHONE_USE", 5.0)], [_det("DISTRACTION", 6.0)])
        self.assertEqual(len(result.missed), 1)
        self.assertEqual([d.type for d in result.false_alarms], ["DISTRACTION"])

    def test_one_detection_cannot_satisfy_two_expectations(self):
        result = match_events(
            [_exp("DISTRACTION", 5.0, 8.0), _exp("DISTRACTION", 6.0, 8.0)], [_det("DISTRACTION", 7.0)]
        )
        self.assertEqual((len(result.matched), len(result.missed)), (1, 1))

    def test_ignored_types_are_not_false_alarms(self):
        result = match_events([], [_det("NO_FACE", 1.0), _det("YAWN", 2.0)], ignore=["NO_FACE"])
        self.assertEqual([d.type for d in result.false_alarms], ["YAWN"])

    def test_slightly_early_detection_is_tolerated(self):
        self.assertEqual(len(match_events([_exp("YAWN", 5.0)], [_det("YAWN", 4.7)]).matched), 1)


class TestLabels(unittest.TestCase):
    def test_all_templates_are_valid(self):
        template_dir = os.path.join(GOLDEN_DIR, "templates")
        names = [n for n in os.listdir(template_dir) if n.endswith(".json")]
        self.assertGreaterEqual(len(names), 12)
        for name in names:
            with open(os.path.join(template_dir, name), encoding="utf-8") as f:
                label = ClipLabel.model_validate(json.load(f))
            self.assertEqual(label.video, name.replace(".json", ".mp4"))

    def test_typos_are_rejected(self):
        with self.assertRaises(ValidationError):
            ClipLabel.model_validate({"video": "a.mp4", "fsm": {"ear_treshold": 0.2}})
        with self.assertRaises(ValidationError):
            ClipLabel.model_validate({"video": "a.mp4", "expected_events": [{"type": "SLEEPY", "start_sec": 1}]})
        with self.assertRaises(ValidationError):
            ClipLabel.model_validate({"video": "a.mp4", "expected": []})

    def test_load_labels_skips_examples_and_templates(self):
        with tempfile.TemporaryDirectory() as tmp:
            os.makedirs(os.path.join(tmp, "templates"))
            for name in ("_example.json", os.path.join("templates", "x.json"), "real.json"):
                with open(os.path.join(tmp, name), "w", encoding="utf-8") as f:
                    json.dump({"video": "real.mp4"}, f)
            self.assertEqual([lb.video for lb, _ in load_labels(tmp)], ["real.mp4"])


class TestCli(unittest.TestCase):
    def test_no_clip_means_not_verified(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(run_eval_main(["--golden-dir", tmp]), 3)

    def test_label_without_video_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "a.json"), "w", encoding="utf-8") as f:
                json.dump({"video": "a.mp4"}, f)
            self.assertEqual(run_eval_main(["--golden-dir", tmp]), 2)

    def test_invalid_label_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "a.json"), "w", encoding="utf-8") as f:
                json.dump({"video": "a.mp4", "unknown_field": 1}, f)
            self.assertEqual(run_eval_main(["--golden-dir", tmp]), 2)


def _write_clip(path: str, seconds_noise: float, seconds_black: float, fps: int = 10):
    writer = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (320, 240))
    rng = np.random.default_rng(1)
    for _ in range(int(seconds_noise * fps)):
        # Coarse blocks: per-pixel noise would average out to a flat image in the health monitor's
        # 32x24 thumbnail and (correctly) read as a covered lens
        blocks = rng.integers(0, 255, (24, 32, 3), dtype=np.uint8)
        writer.write(cv2.resize(blocks, (320, 240), interpolation=cv2.INTER_NEAREST))
    for _ in range(int(seconds_black * fps)):
        writer.write(np.zeros((240, 320, 3), dtype=np.uint8))
    writer.release()


class TestEndToEndReplay(unittest.TestCase):
    """A synthetic clip whose lens gets covered at 4 s must yield exactly one CAMERA_FAULT, on time."""

    @classmethod
    def setUpClass(cls):
        cls.model = load_model()
        cls.lock = threading.Lock()

    def test_covered_lens_detected_on_video_time(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "cover.mp4")
            _write_clip(path, seconds_noise=4.0, seconds_black=4.0)
            label = ClipLabel(
                video="cover.mp4",
                expected_events=[_exp("CAMERA_FAULT", 4.0, 3.0)],
                ignore_events=["NO_FACE"],  # random noise contains no driver
            )
            result = replay_clip(label, path, self.model, self.lock)

        self.assertAlmostEqual(result.duration_sec, 8.0, delta=0.2)
        self.assertEqual(result.match.missed, [])
        self.assertEqual(result.match.false_alarms, [])
        faults = [d for d in result.detected if d.type == "CAMERA_FAULT"]
        self.assertEqual(len(faults), 1)
        # Covered at 4.0 s, fault confirmed after the 2 s hold -> ~6.0 s in VIDEO time
        self.assertAlmostEqual(faults[0].start_sec, 6.0, delta=0.3)

        summary = summarize([result])
        self.assertEqual(summary.overall_recall, 1.0)
        self.assertEqual(summary.false_alarms, 0)


if __name__ == "__main__":
    unittest.main()
