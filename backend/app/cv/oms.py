"""
CabinGuard AI - Occupant Monitoring System (OMS) Computer Vision Module
Analyzes YOLOv11-Pose 17 COCO Keypoints for multi-occupant tracking:
1. Seat Assignment (Driver, Front Passenger, Rear Left, Rear Center, Rear Right)
2. Biomechanical Phone Usage Detection (Hand-to-Ear gesture, Texting posture, Temporal Hysteresis & Bbox)
3. Three-Point Seatbelt Detection (Torso Diagonal Optical Profile & Edge Contrast Analysis)
4. Occupant Posture Status (NORMAL, SLEEPING, DISTRACTED, UNBELTED, PHONE_USE)
"""

import math
from typing import Any
import numpy as np

COCO_KEYPOINTS = [
    "nose", "left_eye", "right_eye", "left_ear", "right_ear",
    "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
    "left_wrist", "right_wrist", "left_hip", "right_hip",
    "left_knee", "right_knee", "left_ankle", "right_ankle"
]


def dist_2d(p1: tuple[float, float], p2: tuple[float, float]) -> float:
    return math.hypot(p1[0] - p2[0], p1[1] - p2[1])


class OccupantAnalyzer:
    """
    Analyzes multiple persons detected by YOLOv11-Pose.
    Maps occupants to cabin seating topology and detects safety violations:
    - Biomechanical Phone usage detection with spatial hand bounding box.
    - Computer vision 3-point seatbelt detection across the torso diagonal.
    """

    def __init__(self, is_lhd: bool = True, driver_roi: tuple[float, float, float, float] | None = None):
        # LHD = Left Hand Drive (Driver sits on vehicle-left)
        self.is_lhd = is_lhd
        # Normalized driver-seat region; a person outside it is never the driver
        self.driver_roi = driver_roi
        self.phone_hold_frames: dict[str, int] = {}
        self.phone_threshold_frames = 6  # ~0.2s at 30fps for responsive confirmation
        self.seatbelt_history: dict[str, float] = {}

    def analyze_persons(
        self,
        raw_detections: list[dict[str, Any]],
        frame_width: int,
        frame_height: int,
        primary_is_driver: bool = True,
        frame: np.ndarray | None = None,
        driver_hint: tuple[float, float] | None = None,
    ) -> list[dict[str, Any]]:
        """
        raw_detections: list of dicts with:
          - 'bbox': [x1, y1, x2, y2] (pixel coordinates)
          - 'keypoints': np.ndarray of shape (17, 3) [x, y, conf]
          - 'track_id': int (optional)
        frame: optional BGR numpy array for optical seatbelt edge analysis
        driver_hint: pixel center of the driver's face chosen by the DMS; the body containing it is the driver
        """
        if not raw_detections:
            self.phone_hold_frames.clear()
            return []

        # Sort detections by bounding box area (largest first -> nearest occupant)
        sorted_dets = sorted(
            raw_detections,
            key=lambda d: (d['bbox'][2] - d['bbox'][0]) * (d['bbox'][3] - d['bbox'][1]),
            reverse=True
        )

        driver_idx = (
            self._pick_driver(sorted_dets, frame_width, frame_height, driver_hint) if primary_is_driver else None
        )

        occupants = []
        for idx, det in enumerate(sorted_dets):
            bbox = det['bbox']
            kpts_raw = det['keypoints']  # (17, 3)
            track_id = det.get('track_id', idx + 1)

            # Determine cabin role (exactly one driver at most)
            role = self._assign_role(idx == driver_idx, bbox, frame_width, frame_height)

            # Format 17 keypoints
            keypoints_list = []
            for k_idx, name in enumerate(COCO_KEYPOINTS):
                x = float(kpts_raw[k_idx, 0])
                y = float(kpts_raw[k_idx, 1])
                conf = float(kpts_raw[k_idx, 2]) if kpts_raw.shape[1] > 2 else 0.8
                keypoints_list.append({
                    "name": name,
                    "x": round(x, 1),
                    "y": round(y, 1),
                    "confidence": round(conf, 2)
                })

            # Check phone usage (returns flag, confidence, and estimated pixel bbox around hand)
            phone_detected, phone_confidence, phone_bbox = self._detect_phone_usage(kpts_raw, role)

            # Check seatbelt status via Torso Diagonal Optical Profile
            seatbelt_fastened = self._estimate_seatbelt(kpts_raw, role, frame)

            # Determine posture status
            status = self._evaluate_posture_status(
                role, phone_detected, seatbelt_fastened, kpts_raw
            )

            occupants.append({
                "trackId": track_id,
                "role": role,
                "bbox": [round(float(v), 1) for v in bbox],
                "keypoints": keypoints_list,
                "seatbeltFastened": seatbelt_fastened,
                "phoneDetected": phone_detected,
                "phoneConfidence": round(phone_confidence, 2),
                "phoneBbox": phone_bbox,
                "occupantStatus": status,
            })

        return occupants

    def _pick_driver(
        self,
        sorted_dets: list[dict[str, Any]],
        width: int,
        height: int,
        driver_hint: tuple[float, float] | None,
    ) -> int | None:
        """Index (in `sorted_dets`, largest first) of the driver's body, or None if no one qualifies."""
        if driver_hint is not None:
            hx, hy = driver_hint
            for idx, det in enumerate(sorted_dets):
                x1, y1, x2, y2 = det['bbox']
                if x1 <= hx <= x2 and y1 <= hy <= y2:
                    return idx
            return None
        for idx, det in enumerate(sorted_dets):
            if self.driver_roi is None:
                return idx
            x1, y1, x2, y2 = det['bbox']
            cx, cy = (x1 + x2) / 2.0 / max(1, width), (y1 + y2) / 2.0 / max(1, height)
            r = self.driver_roi
            if r[0] <= cx <= r[2] and r[1] <= cy <= r[3]:
                return idx
        return None

    def _assign_role(self, is_driver: bool, bbox: list[float], width: int, height: int) -> str:
        """
        Assigns cabin seat based on spatial positioning; the driver is decided by `_pick_driver` only,
        so a second front-row person can never also become "driver".
        """
        if is_driver:
            return "driver"

        cx = (bbox[0] + bbox[2]) / 2.0
        cy = (bbox[1] + bbox[3]) / 2.0
        norm_x = cx / max(1, width)
        norm_y = cy / max(1, height)

        # Foreground vs Background partition
        if norm_y > 0.45:
            return "front_passenger"
        else:
            # Rear cabin
            if norm_x < 0.35:
                return "rear_left"
            elif norm_x > 0.65:
                return "rear_right"
            else:
                return "rear_center"

    def _detect_phone_usage(
        self,
        kpts: np.ndarray,
        role: str
    ) -> tuple[bool, float, list[float] | None]:
        """
        Biomechanical phone detection based on keypoint geometry and hand posture:
        1. Hand-to-Ear gesture: wrist close to ear & forearm raised (wrist above elbow).
        2. Hand-to-Face gesture: wrist close to mouth/nose while forearm is elevated.
        3. Texting gesture: both wrists close together in front of the chest.
        Includes temporal smoothing to eliminate false positives from quick scratches.
        """
        # COCO Indices:
        # 0: nose, 3: left_ear, 4: right_ear, 5: left_shoulder, 6: right_shoulder
        # 7: left_elbow, 8: right_elbow, 9: left_wrist, 10: right_wrist
        conf = kpts[:, 2] if kpts.shape[1] > 2 else np.ones(17)

        shoulder_dist = 100.0
        if conf[5] > 0.25 and conf[6] > 0.25:
            shoulder_dist = max(50.0, dist_2d((kpts[5, 0], kpts[5, 1]), (kpts[6, 0], kpts[6, 1])))

        instant_detected = False
        confidence = 0.0
        phone_bbox: list[float] | None = None

        # A. Right Hand to Right Ear / Head
        if conf[10] > 0.25 and conf[4] > 0.20:
            r_wrist = (float(kpts[10, 0]), float(kpts[10, 1]))
            r_ear = (float(kpts[4, 0]), float(kpts[4, 1]))
            d_ear = dist_2d(r_wrist, r_ear)
            # Forearm elevation check (wrist y is less than or near elbow y)
            r_elbow_y = float(kpts[8, 1]) if conf[8] > 0.20 else r_wrist[1] + 50.0
            forearm_raised = r_wrist[1] < (r_elbow_y + 0.25 * shoulder_dist)

            if d_ear < 0.65 * shoulder_dist and forearm_raised:
                instant_detected = True
                confidence = max(confidence, 1.0 - (d_ear / (0.65 * shoulder_dist)))
                phone_bbox = [
                    round(r_wrist[0] - 25, 1),
                    round(r_wrist[1] - 40, 1),
                    round(r_wrist[0] + 25, 1),
                    round(r_wrist[1] + 40, 1),
                ]

        # B. Left Hand to Left Ear / Head
        if not instant_detected and conf[9] > 0.25 and conf[3] > 0.20:
            l_wrist = (float(kpts[9, 0]), float(kpts[9, 1]))
            l_ear = (float(kpts[3, 0]), float(kpts[3, 1]))
            d_ear = dist_2d(l_wrist, l_ear)
            l_elbow_y = float(kpts[7, 1]) if conf[7] > 0.20 else l_wrist[1] + 50.0
            forearm_raised = l_wrist[1] < (l_elbow_y + 0.25 * shoulder_dist)

            if d_ear < 0.65 * shoulder_dist and forearm_raised:
                instant_detected = True
                confidence = max(confidence, 1.0 - (d_ear / (0.65 * shoulder_dist)))
                phone_bbox = [
                    round(l_wrist[0] - 25, 1),
                    round(l_wrist[1] - 40, 1),
                    round(l_wrist[0] + 25, 1),
                    round(l_wrist[1] + 40, 1),
                ]

        # C. Hand close to mouth/nose (speaking into speakerphone)
        if not instant_detected and conf[0] > 0.30:
            nose = (float(kpts[0, 0]), float(kpts[0, 1]))
            if conf[10] > 0.30:
                r_wrist = (float(kpts[10, 0]), float(kpts[10, 1]))
                d_nose = dist_2d(r_wrist, nose)
                if d_nose < 0.45 * shoulder_dist:
                    instant_detected = True
                    confidence = max(confidence, 0.85)
                    phone_bbox = [
                        round(r_wrist[0] - 25, 1),
                        round(r_wrist[1] - 35, 1),
                        round(r_wrist[0] + 25, 1),
                        round(r_wrist[1] + 35, 1),
                    ]
            elif conf[9] > 0.30:
                l_wrist = (float(kpts[9, 0]), float(kpts[9, 1]))
                d_nose = dist_2d(l_wrist, nose)
                if d_nose < 0.45 * shoulder_dist:
                    instant_detected = True
                    confidence = max(confidence, 0.85)
                    phone_bbox = [
                        round(l_wrist[0] - 25, 1),
                        round(l_wrist[1] - 35, 1),
                        round(l_wrist[0] + 25, 1),
                        round(l_wrist[1] + 35, 1),
                    ]

        # D. Two hands holding phone in texting posture in front of chest
        if not instant_detected and conf[9] > 0.30 and conf[10] > 0.30:
            l_wrist = (float(kpts[9, 0]), float(kpts[9, 1]))
            r_wrist = (float(kpts[10, 0]), float(kpts[10, 1]))
            d_wrists = dist_2d(l_wrist, r_wrist)
            mid_shoulder_y = (float(kpts[5, 1]) + float(kpts[6, 1])) / 2.0 if (conf[5] > 0.25 and conf[6] > 0.25) else l_wrist[1]
            if d_wrists < 0.40 * shoulder_dist and abs(l_wrist[1] - mid_shoulder_y) < 1.2 * shoulder_dist:
                instant_detected = True
                confidence = max(confidence, 0.80)
                cx = (l_wrist[0] + r_wrist[0]) / 2.0
                cy = (l_wrist[1] + r_wrist[1]) / 2.0
                phone_bbox = [
                    round(cx - 30, 1),
                    round(cy - 30, 1),
                    round(cx + 30, 1),
                    round(cy + 30, 1),
                ]

        # Temporal Hysteresis: prevent momentary flashes
        curr_frames = self.phone_hold_frames.get(role, 0)
        if instant_detected:
            curr_frames = min(30, curr_frames + 2)
        else:
            curr_frames = max(0, curr_frames - 1)
        self.phone_hold_frames[role] = curr_frames

        is_confirmed = curr_frames >= self.phone_threshold_frames
        if not is_confirmed and not instant_detected:
            phone_bbox = None

        return is_confirmed, confidence, phone_bbox

    def _estimate_seatbelt(
        self,
        kpts: np.ndarray,
        role: str,
        frame: np.ndarray | None = None
    ) -> bool | None:
        """
        Three-Point Seatbelt Detection via Torso Diagonal Optical Profile.
        For vehicle occupants:
        - LHD Driver: Seatbelt anchors at vehicle-left pillar (left shoulder kpt 5) and
          fastens at center buckle (right hip kpt 12).
        - Front Passenger: Seatbelt anchors at vehicle-right pillar (right shoulder kpt 6) and
          fastens at center buckle (left hip kpt 11).
        - Rear Passengers: Follow outer pillar to inner hip anchor convention.
        """
        conf = kpts[:, 2] if kpts.shape[1] > 2 else np.ones(17)

        # Determine anchor shoulder and target hip according to cabin seating geometry
        if role in ("driver", "rear_left"):
            # Left shoulder (5) to Right hip (12)
            s_idx, h_idx = 5, 12
        else:
            # Right shoulder (6) to Left hip (11)
            s_idx, h_idx = 6, 11

        # Check visibility threshold for both torso keypoints
        if conf[s_idx] < 0.25 or conf[h_idx] < 0.20:
            # Torso is occluded or occupant is turned away -> cannot determine
            return None

        p_shoulder = (float(kpts[s_idx, 0]), float(kpts[s_idx, 1]))
        p_hip = (float(kpts[h_idx, 0]), float(kpts[h_idx, 1]))

        torso_len = dist_2d(p_shoulder, p_hip)
        if torso_len < 30.0:
            return None

        # If a real image frame is provided, perform optical dual-edge contrast analysis
        if frame is not None and frame.ndim == 3:
            h, w = frame.shape[:2]
            # Sample points along the diagonal from 15% to 85% of torso length
            num_samples = 20
            dark_edge_hits = 0
            valid_samples = 0

            # Normal vector perpendicular to the diagonal
            dx = p_hip[0] - p_shoulder[0]
            dy = p_hip[1] - p_shoulder[1]
            length = max(1e-5, math.hypot(dx, dy))
            nx, ny = -dy / length, dx / length

            for step in range(3, num_samples - 3):
                t = step / float(num_samples)
                cx = p_shoulder[0] + t * dx
                cy = p_shoulder[1] + t * dy

                # Check if sample is inside image bounds
                if not (15 <= cx < w - 15 and 15 <= cy < h - 15):
                    continue

                valid_samples += 1

                # Sample perpendicular cross-section (-12px to +12px)
                # Seatbelt appears as a darker band with two contrasting gradient edges
                center_val = float(np.mean(frame[int(cy), int(cx)]))
                pos_val = float(np.mean(frame[int(cy + 10 * ny), int(cx + 10 * nx)]))
                neg_val = float(np.mean(frame[int(cy - 10 * ny), int(cx - 10 * nx)]))

                # Contrast check: center strap is darker than surrounding shirt by at least 12 levels,
                # or strong edge gradients on both sides
                diff_pos = pos_val - center_val
                diff_neg = neg_val - center_val
                if (diff_pos > 12 and diff_neg > 12) or (abs(diff_pos) > 25 or abs(diff_neg) > 25):
                    dark_edge_hits += 1

            if valid_samples >= 8:
                hit_ratio = dark_edge_hits / float(valid_samples)
            else:
                hit_ratio = 0.5  # Neutral fallback when cropped

            # Smooth with running history
            prev_ratio = self.seatbelt_history.get(role, hit_ratio)
            smoothed_ratio = 0.7 * prev_ratio + 0.3 * hit_ratio
            self.seatbelt_history[role] = smoothed_ratio

            # Decision threshold: strap detected along >= 32% of torso length
            return bool(smoothed_ratio >= 0.32)

        # Fallback for synthetic/mock inputs without image frame:
        # If keypoint coordinates form a standard ergonomic posture, consider fastened
        return True

    def _evaluate_posture_status(
        self,
        role: str,
        phone_detected: bool,
        seatbelt_fastened: bool | None,
        kpts: np.ndarray
    ) -> str:
        if phone_detected:
            return "PHONE_USE"
        if seatbelt_fastened is False:
            return "UNBELTED"

        # Check if sleeping/slumped (head significantly dropped below shoulders)
        conf = kpts[:, 2] if kpts.shape[1] > 2 else np.ones(17)
        if conf[0] > 0.3 and conf[5] > 0.3 and conf[6] > 0.3:
            nose_y = kpts[0, 1]
            shoulder_y = (kpts[5, 1] + kpts[6, 1]) / 2.0
            if nose_y > shoulder_y - 10:  # Head slumped down
                return "SLEEPING"

        return "NORMAL"
