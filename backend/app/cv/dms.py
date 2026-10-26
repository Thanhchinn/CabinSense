"""
CabinGuard AI - Driver Monitoring System (DMS) Computer Vision Module
Powered by MediaPipe FaceLandmarker (478 3D landmarks + Blendshapes) + OpenCV solvePnP:
1. 50 Anatomical Facial Landmarks (mapped directly from real 3D face mesh)
2. Real-time Eye Aspect Ratio (EAR) & Eye Closure Blinking Blendshapes
3. Real-time Mouth Aspect Ratio (MAR) & Jaw Opening / Yawning Detection
4. 3D Head Pose Estimation (Perspective-n-Point + RQ Decomposition) -> Yaw, Pitch, Roll
5. PERCLOS (P80) 60-Second Rolling Window
6. EMA Smoothing for temporal stability
"""

import os
import math
import cv2
import numpy as np
from collections import deque
from typing import List, Tuple, Dict, Any, Optional

import mediapipe as mp

# Landmark model file path
BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LANDMARKER_MODEL_PATH = os.path.join(BASE_DIR, "weights", "face_landmarker.task")

# Standard 3D Anthropometric Model Points (in millimeters, matching OpenCV image coordinates)
FACE_3D_MODEL = np.array([
    (0.0, 0.0, 0.0),             # Nose tip
    (0.0, 65.0, 15.0),           # Chin
    (-43.0, -35.0, 30.0),        # Left eye outer corner
    (43.0, -35.0, 30.0),         # Right eye outer corner
    (-30.0, 30.0, 25.0),         # Left mouth corner
    (30.0, 30.0, 25.0),          # Right mouth corner
], dtype=np.float64)

# 50 Landmark Indices from MediaPipe 478 Mesh:
# 0..4: Left Eyebrow (5 pts)
LEFT_EYEBROW_INDICES = [70, 63, 105, 66, 107]
# 5..9: Right Eyebrow (5 pts)
RIGHT_EYEBROW_INDICES = [336, 296, 334, 293, 300]
# 10..13: Nose bridge & tip (4 pts, index 13 = 1 is Nose Apex)
NOSE_INDICES = [168, 6, 197, 1]
# 14..21: Left Eye closed polygon (8 pts)
LEFT_EYE_INDICES = [33, 160, 158, 133, 153, 144, 145, 159]
# 22..29: Right Eye closed polygon (8 pts)
RIGHT_EYE_INDICES = [362, 385, 387, 263, 373, 380, 374, 386]
# 30..41: Outer Lips closed polygon (12 pts)
OUTER_LIPS_INDICES = [61, 40, 37, 0, 267, 270, 291, 321, 314, 17, 84, 91]
# 42..49: Inner Lips closed polygon (8 pts)
INNER_LIPS_INDICES = [78, 82, 13, 312, 308, 317, 14, 87]

LANDMARKS_50_INDICES = (
    LEFT_EYEBROW_INDICES +
    RIGHT_EYEBROW_INDICES +
    NOSE_INDICES +
    LEFT_EYE_INDICES +
    RIGHT_EYE_INDICES +
    OUTER_LIPS_INDICES +
    INNER_LIPS_INDICES
)


def dist_2d(p1: Tuple[float, float], p2: Tuple[float, float]) -> float:
    return math.hypot(p1[0] - p2[0], p1[1] - p2[1])


def solve_head_pose_pnp(
    image_pts_6: List[Tuple[float, float]],
    frame_width: int = 640,
    frame_height: int = 480,
    calib_yaw_zero: float = 0.0,
    calib_pitch_zero: float = 0.0,
    calib_roll_zero: float = 0.0,
) -> Tuple[float, float, float]:
    """
    Solves Perspective-n-Point to return (Yaw, Pitch, Roll) in degrees using RQ decomposition.
    """
    if len(image_pts_6) < 6:
        return 0.0, 0.0, 0.0

    pts_2d = np.array(image_pts_6, dtype=np.float64)

    # Camera Intrinsic Matrix approximation
    focal_length = frame_width
    center = (frame_width / 2.0, frame_height / 2.0)
    camera_matrix = np.array([
        [focal_length, 0, center[0]],
        [0, focal_length, center[1]],
        [0, 0, 1]
    ], dtype=np.float64)

    dist_coeffs = np.zeros((4, 1), dtype=np.float64)

    success, rvec, tvec = cv2.solvePnP(
        FACE_3D_MODEL,
        pts_2d,
        camera_matrix,
        dist_coeffs,
        flags=cv2.SOLVEPNP_ITERATIVE
    )

    if not success:
        return 0.0, 0.0, 0.0

    rmat, _ = cv2.Rodrigues(rvec)
    angles, _, _, _, _, _ = cv2.RQDecomp3x3(rmat)
    pitch, yaw, roll = angles[0], angles[1], angles[2]

    yaw_adj = float(round(yaw - calib_yaw_zero, 1))
    pitch_adj = float(round(pitch - calib_pitch_zero, 1))
    roll_adj = float(round(roll - calib_roll_zero, 1))

    return yaw_adj, pitch_adj, roll_adj


class PerclosTracker:
    """
    Maintains a 60-second sliding time window to calculate PERCLOS (P80).
    Returns ratio [0.0 .. 1.0].
    """
    def __init__(self, window_seconds: float = 60.0):
        self.window_seconds = window_seconds
        self.samples = deque()

    def update(self, t_now: float, ear: float, ear_thresh: float = 0.22) -> float:
        cutoff = t_now - self.window_seconds
        while self.samples and self.samples[0][0] < cutoff:
            self.samples.popleft()

        self.samples.append((t_now, ear))
        if len(self.samples) < 2:
            return 0.0

        closed_count = sum(1 for _, val in self.samples if val < ear_thresh)
        perclos_ratio = closed_count / len(self.samples)
        return float(round(perclos_ratio, 3))


class EmaFilter:
    """Exponential Moving Average filter for smoothing biometrics."""
    def __init__(self, alpha: float = 0.5):
        self.alpha = alpha
        self.value: Optional[float] = None

    def update(self, new_val: float) -> float:
        if self.value is None:
            self.value = new_val
        else:
            self.value = self.alpha * new_val + (1.0 - self.alpha) * self.value
        return float(round(self.value, 3))


class FacialLandmarksSynthesizer:
    """
    High-fidelity Driver Monitoring System (DMS) processor.
    Uses MediaPipe FaceLandmarker for true 3D facial landmarks and blendshapes.
    """
    def __init__(self):
        self.ear_ema = EmaFilter(alpha=0.6)
        self.mar_ema = EmaFilter(alpha=0.6)
        self.yaw_ema = EmaFilter(alpha=0.45)
        self.pitch_ema = EmaFilter(alpha=0.45)
        self.perclos_tracker = PerclosTracker(window_seconds=60.0)
        self.detector = None

        self._init_detector()

    def _init_detector(self):
        try:
            if os.path.exists(LANDMARKER_MODEL_PATH):
                BaseOptions = mp.tasks.BaseOptions
                FaceLandmarker = mp.tasks.vision.FaceLandmarker
                FaceLandmarkerOptions = mp.tasks.vision.FaceLandmarkerOptions
                VisionRunningMode = mp.tasks.vision.RunningMode

                options = FaceLandmarkerOptions(
                    base_options=BaseOptions(model_asset_path=LANDMARKER_MODEL_PATH),
                    running_mode=VisionRunningMode.IMAGE,
                    num_faces=1,
                    min_face_detection_confidence=0.45,
                    min_face_presence_confidence=0.45,
                    min_tracking_confidence=0.45,
                    output_face_blendshapes=True
                )
                self.detector = FaceLandmarker.create_from_options(options)
                print(f"[DMS] MediaPipe FaceLandmarker initialized from {LANDMARKER_MODEL_PATH}", flush=True)
            else:
                print(f"[DMS] WARNING: {LANDMARKER_MODEL_PATH} not found. Using fallback.", flush=True)
        except Exception as e:
            print(f"[DMS] FaceLandmarker init failed: {e}. Using fallback.", flush=True)
            self.detector = None

    def process_frame(
        self,
        frame: np.ndarray,
        t_now: float,
        ear_thresh: float = 0.22,
        calib_zeros: Tuple[float, float, float] = (0.0, 0.0, 0.0)
    ) -> Dict[str, Any]:
        """
        Processes camera image and computes real biometrics (EAR, MAR, 3D Pose, 50 Landmarks).
        """
        h_frame, w_frame = frame.shape[:2]

        if self.detector is not None:
            try:
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                res = self.detector.detect(mp_img)

                if res.face_landmarks and len(res.face_landmarks) > 0:
                    lms = res.face_landmarks[0]

                    def px(idx: int) -> Tuple[float, float]:
                        return (lms[idx].x * w_frame, lms[idx].y * h_frame)

                    def dist_lms(i1: int, i2: int) -> float:
                        p1, p2 = px(i1), px(i2)
                        return math.hypot(p1[0] - p2[0], p1[1] - p2[1])

                    # 1. Real EAR from Eye Eyelid Contour points
                    l_v1 = dist_lms(160, 144)
                    l_v2 = dist_lms(158, 153)
                    l_h = max(1e-5, dist_lms(33, 133))
                    left_ear = (l_v1 + l_v2) / (2.0 * l_h)

                    r_v1 = dist_lms(385, 380)
                    r_v2 = dist_lms(387, 373)
                    r_h = max(1e-5, dist_lms(362, 263))
                    right_ear = (r_v1 + r_v2) / (2.0 * r_h)

                    ear_raw = (left_ear + right_ear) / 2.0

                    # 2. Real MAR from Inner Lip points
                    horiz_m = max(1e-5, dist_lms(78, 308))
                    vert_m = (dist_lms(82, 87) + dist_lms(13, 14) + dist_lms(312, 317)) / 3.0
                    mar_raw = vert_m / horiz_m

                    # Read Blendshapes for reinforced eye-blink and jaw-open detection
                    if res.face_blendshapes and len(res.face_blendshapes) > 0:
                        shapes = {cat.category_name: cat.score for cat in res.face_blendshapes[0]}
                        blink_score = (shapes.get("eyeBlinkLeft", 0.0) + shapes.get("eyeBlinkRight", 0.0)) / 2.0
                        jaw_open_score = shapes.get("jawOpen", 0.0)

                        # Reinforce: if eyes are closed by blendshapes, ensure EAR drops
                        if blink_score > 0.55:
                            ear_raw = min(ear_raw, 0.12 * (1.0 - (blink_score - 0.55)))

                        # Reinforce: if mouth is yawning wide by blendshapes, ensure MAR spikes
                        if jaw_open_score > 0.35:
                            mar_raw = max(mar_raw, jaw_open_score * 0.95)

                    ear_smooth = self.ear_ema.update(ear_raw)
                    mar_smooth = self.mar_ema.update(mar_raw)
                    perclos = self.perclos_tracker.update(t_now, ear_smooth, ear_thresh=ear_thresh)

                    # 3. Real 3D Head Pose (PnP) from 6 Anatomical Anchors
                    # Nose (1), Chin (152), Left Eye Outer (33), Right Eye Outer (263), Left Mouth (61), Right Mouth (291)
                    img_left_eye = px(33)
                    img_right_eye = px(263)
                    # Order by image x
                    left_outer, right_outer = (img_left_eye, img_right_eye) if img_left_eye[0] <= img_right_eye[0] else (img_right_eye, img_left_eye)

                    pnp_6 = [
                        px(1),        # 1: Nose tip
                        px(152),      # 2: Chin
                        left_outer,   # 3: Left eye outer
                        right_outer,  # 4: Right eye outer
                        px(61),       # 5: Left mouth corner
                        px(291)       # 6: Right mouth corner
                    ]

                    yaw_raw, pitch_raw, roll_raw = solve_head_pose_pnp(
                        pnp_6,
                        frame_width=w_frame,
                        frame_height=h_frame,
                        calib_yaw_zero=calib_zeros[0],
                        calib_pitch_zero=calib_zeros[1],
                        calib_roll_zero=calib_zeros[2],
                    )

                    yaw = self.yaw_ema.update(yaw_raw)
                    pitch = self.pitch_ema.update(pitch_raw)
                    roll = roll_raw

                    gaze_status = "Đang nhìn đường"
                    if abs(yaw) > 25:
                        gaze_status = "Quay phải lệch" if yaw > 0 else "Quay trái lệch"
                    elif pitch < -15:
                        gaze_status = "Cúi đầu"
                    elif pitch > 20:
                        gaze_status = "Ngẩng đầu"

                    # 4. Extract Real 50 Facial Landmarks (normalized [x, y, conf])
                    landmarks_50 = []
                    for idx in LANDMARKS_50_INDICES:
                        lm = lms[idx]
                        landmarks_50.append([
                            round(float(lm.x), 4),
                            round(float(lm.y), 4),
                            round(float(getattr(lm, 'presence', 0.99) or 0.99), 2)
                        ])

                    return {
                        "face_detected": True,
                        "ear": float(ear_smooth),
                        "ear_threshold": ear_thresh,
                        "perclos_60s_pct": float(perclos),
                        "mar": float(mar_smooth),
                        "head_pose": {
                            "yaw": float(yaw),
                            "pitch": float(pitch),
                            "roll": float(roll),
                            "gaze_status": gaze_status,
                        },
                        "landmarks_50": landmarks_50,
                    }
            except Exception as e:
                print(f"[DMS] process_frame error: {e}", flush=True)

        # Fallback if no face detected
        return {
            "face_detected": False,
            "ear": 0.0,
            "ear_threshold": ear_thresh,
            "perclos_60s_pct": 0.0,
            "mar": 0.0,
            "head_pose": {
                "yaw": 0.0,
                "pitch": 0.0,
                "roll": 0.0,
                "gaze_status": "Mất dấu khuôn mặt",
            },
            "landmarks_50": [],
        }

    # Backward compatibility method
    def process(
        self,
        head_kpts_5: List[Tuple[float, float, float]],
        frame_shape: Tuple[int, int],
        t_now: float,
        ear_thresh: float = 0.22,
        calib_zeros: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    ) -> Dict[str, Any]:
        """Deprecated compatibility method."""
        return {
            "face_detected": True,
            "ear": 0.30,
            "ear_threshold": ear_thresh,
            "perclos_60s_pct": 0.0,
            "mar": 0.18,
            "head_pose": {"yaw": 0.0, "pitch": 0.0, "roll": 0.0, "gaze_status": "Đang nhìn đường"},
            "landmarks_50": []
        }
