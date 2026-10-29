"""
CabinGuard AI - Per-driver calibration from live monitoring samples

While the driver looks straight at the road for a few seconds, the stream loop collects
per-frame measurements; `compute_calibration` turns them into:
- EAR baseline: mean of the samples between P20 and P90 (blinks and outliers removed)
- personal eyes-closed threshold: clamp(0.75 x baseline, 0.16, 0.28)
- head-pose zeros (yaw0, pitch0): the camera mounting offset, subtracted from every later reading
Pure functions only: easy to test without camera or model.
"""

from dataclasses import dataclass

import numpy as np

EAR_THRESHOLD_FACTOR = 0.75
EAR_THRESHOLD_MIN = 0.16
EAR_THRESHOLD_MAX = 0.28

MIN_SAMPLES = 30
MIN_FACE_RATIO = 0.6
# Head must be held still: larger spread means the driver was not looking at one point
MAX_POSE_STD_DEG = 6.0
# Larger offsets mean the driver was not facing the road (or the camera is badly mounted)
MAX_POSE_OFFSET_DEG = 35.0
PLAUSIBLE_EAR_BASELINE = (0.15, 0.50)


@dataclass(frozen=True)
class CalibrationSample:
    face_detected: bool
    ear: float
    mar: float
    yaw: float
    pitch: float


@dataclass(frozen=True)
class CalibrationResult:
    ear_baseline: float
    ear_threshold: float
    mar_baseline: float
    yaw_zero: float
    pitch_zero: float
    samples_used: int


class CalibrationError(ValueError):
    """Raised with a message the driver can act on."""


def personal_ear_threshold(ear_baseline: float) -> float:
    return round(min(EAR_THRESHOLD_MAX, max(EAR_THRESHOLD_MIN, EAR_THRESHOLD_FACTOR * ear_baseline)), 3)


def compute_calibration(
    samples: list[CalibrationSample],
    current_zeros: tuple[float, float] = (0.0, 0.0),
) -> CalibrationResult:
    """`samples` yaw/pitch are already corrected by `current_zeros`; the new zeros are absolute."""
    if len(samples) < MIN_SAMPLES:
        raise CalibrationError("Chưa đủ dữ liệu. Hãy giữ camera hoạt động và thử lại.")

    with_face = [s for s in samples if s.face_detected]
    if len(with_face) < MIN_FACE_RATIO * len(samples):
        raise CalibrationError("Không thấy rõ khuôn mặt tài xế. Hãy ngồi đúng vị trí, nhìn về phía trước.")

    ears = np.array([s.ear for s in with_face])
    p20, p90 = np.percentile(ears, [20, 90])
    core = ears[(ears >= p20) & (ears <= p90)]
    ear_baseline = float(core.mean()) if core.size else float(np.median(ears))
    if not PLAUSIBLE_EAR_BASELINE[0] <= ear_baseline <= PLAUSIBLE_EAR_BASELINE[1]:
        raise CalibrationError("Độ mở mắt đo được bất thường. Hãy mở mắt tự nhiên, bỏ kính râm rồi thử lại.")

    yaws = np.array([s.yaw for s in with_face])
    pitches = np.array([s.pitch for s in with_face])
    if yaws.std() > MAX_POSE_STD_DEG or pitches.std() > MAX_POSE_STD_DEG:
        raise CalibrationError("Đầu chuyển động trong lúc đo. Hãy giữ đầu yên, nhìn thẳng về phía trước.")

    yaw_zero = current_zeros[0] + float(np.median(yaws))
    pitch_zero = current_zeros[1] + float(np.median(pitches))
    if abs(yaw_zero) > MAX_POSE_OFFSET_DEG or abs(pitch_zero) > MAX_POSE_OFFSET_DEG:
        raise CalibrationError("Hướng nhìn lệch quá nhiều so với camera. Hãy nhìn thẳng về phía trước.")

    return CalibrationResult(
        ear_baseline=round(ear_baseline, 3),
        ear_threshold=personal_ear_threshold(ear_baseline),
        mar_baseline=round(float(np.median([s.mar for s in with_face])), 3),
        yaw_zero=round(yaw_zero, 1),
        pitch_zero=round(pitch_zero, 1),
        samples_used=int(len(with_face)),
    )
