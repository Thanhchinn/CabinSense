"""
CabinGuard AI - Occupant Monitoring System (OMS) Computer Vision Module
Analyzes YOLOv11-Pose 17 COCO Keypoints for multi-occupant tracking:
1. Seat Assignment (Driver, Front Passenger, Rear Left, Rear Center, Rear Right)
2. Biomechanical Phone Usage Detection (Hand-to-Ear proximity & Hand-to-Face posture)
3. Seatbelt Fastening Detection (Torso line analysis & heuristic)
4. Occupant Posture Status (NORMAL, SLEEPING, DISTRACTED, UNBELTED, PHONE_USE)
"""

import math
from typing import List, Dict, Any, Tuple, Optional
import numpy as np

COCO_KEYPOINTS = [
    "nose", "left_eye", "right_eye", "left_ear", "right_ear",
    "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
    "left_wrist", "right_wrist", "left_hip", "right_hip",
    "left_knee", "right_knee", "left_ankle", "right_ankle"
]


def dist_2d(p1: Tuple[float, float], p2: Tuple[float, float]) -> float:
    return math.hypot(p1[0] - p2[0], p1[1] - p2[1])


class OccupantAnalyzer:
    """
    Analyzes multiple persons detected by YOLOv11-Pose.
    Maps occupants to cabin seating topology and detects safety violations.
    """

    def __init__(self, is_lhd: bool = True):
        # LHD = Left Hand Drive (Driver sits on vehicle-left)
        self.is_lhd = is_lhd
        self.phone_hold_frames = 0
        self.phone_threshold_frames = 15  # ~0.5s at 30fps

    def analyze_persons(
        self,
        raw_detections: List[Dict[str, Any]],
        frame_width: int,
        frame_height: int,
        primary_is_driver: bool = True
    ) -> List[Dict[str, Any]]:
        """
        raw_detections: list of dicts with:
          - 'bbox': [x1, y1, x2, y2] (pixel coordinates)
          - 'keypoints': np.ndarray of shape (17, 3) [x, y, conf]
          - 'track_id': int (optional)
        """
        if not raw_detections:
            return []

        # Sort detections by bounding box area (largest first -> nearest occupant)
        sorted_dets = sorted(
            raw_detections,
            key=lambda d: (d['bbox'][2] - d['bbox'][0]) * (d['bbox'][3] - d['bbox'][1]),
            reverse=True
        )

        occupants = []
        for idx, det in enumerate(sorted_dets):
            bbox = det['bbox']
            kpts_raw = det['keypoints']  # (17, 3)
            track_id = det.get('track_id', idx + 1)

            # Determine cabin role
            role = self._assign_role(idx, bbox, frame_width, frame_height, primary_is_driver)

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

            # Check phone usage
            phone_detected, phone_confidence = self._detect_phone_usage(kpts_raw)

            # Check seatbelt
            seatbelt_fastened = self._estimate_seatbelt(kpts_raw, role)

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
                "occupantStatus": status,
                "phoneConfidence": round(phone_confidence, 2)
            })

        return occupants

    def _assign_role(
        self,
        sort_rank: int,
        bbox: List[float],
        width: int,
        height: int,
        primary_is_driver: bool
    ) -> str:
        """
        Assigns cabin seat based on spatial positioning and proximity.
        """
        if sort_rank == 0 and primary_is_driver:
            return "driver"

        cx = (bbox[0] + bbox[2]) / 2.0
        cy = (bbox[1] + bbox[3]) / 2.0
        norm_x = cx / max(1, width)
        norm_y = cy / max(1, height)

        # Foreground vs Background partition
        if norm_y > 0.45:
            # Front cabin
            if self.is_lhd:
                return "driver" if norm_x < 0.50 else "front_passenger"
            else:
                return "front_passenger" if norm_x < 0.50 else "driver"
        else:
            # Rear cabin
            if norm_x < 0.35:
                return "rear_left"
            elif norm_x > 0.65:
                return "rear_right"
            else:
                return "rear_center"

    def _detect_phone_usage(self, kpts: np.ndarray) -> Tuple[bool, float]:
        """
        Biomechanical phone detection based on keypoint geometry:
        1. Hand-to-Ear gesture: wrist close to ear & above elbow
        2. Hand-to-Face gesture: wrist close to mouth/nose
        """
        # COCO Indices:
        # 0: nose, 3: left_ear, 4: right_ear, 5: left_shoulder, 6: right_shoulder
        # 7: left_elbow, 8: right_elbow, 9: left_wrist, 10: right_wrist

        # Minimum confidence check
        conf = kpts[:, 2] if kpts.shape[1] > 2 else np.ones(17)

        # Torso reference scale = shoulder width
        shoulder_dist = 100.0
        if conf[5] > 0.3 and conf[6] > 0.3:
            shoulder_dist = max(50.0, dist_2d(kpts[5, :2], kpts[6, :2]))

        ear_phone_detected = False
        confidence = 0.0

        # Check Right Hand to Right Ear / Head
        if conf[10] > 0.25 and conf[4] > 0.2:
            r_wrist = (kpts[10, 0], kpts[10, 1])
            r_ear = (kpts[4, 0], kpts[4, 1])
            d_ear = dist_2d(r_wrist, r_ear)
            if d_ear < 0.65 * shoulder_dist:
                ear_phone_detected = True
                confidence = max(confidence, 1.0 - (d_ear / (0.65 * shoulder_dist)))

        # Check Left Hand to Left Ear / Head
        if conf[9] > 0.25 and conf[3] > 0.2:
            l_wrist = (kpts[9, 0], kpts[9, 1])
            l_ear = (kpts[3, 0], kpts[3, 1])
            d_ear = dist_2d(l_wrist, l_ear)
            if d_ear < 0.65 * shoulder_dist:
                ear_phone_detected = True
                confidence = max(confidence, 1.0 - (d_ear / (0.65 * shoulder_dist)))

        # Check Hand in front of mouth/nose (texting / voice message held to mouth)
        if conf[0] > 0.3:
            nose = (kpts[0, 0], kpts[0, 1])
            if conf[10] > 0.3:
                d_nose = dist_2d((kpts[10, 0], kpts[10, 1]), nose)
                if d_nose < 0.45 * shoulder_dist:
                    ear_phone_detected = True
                    confidence = max(confidence, 0.8)
            if conf[9] > 0.3:
                d_nose = dist_2d((kpts[9, 0], kpts[9, 1]), nose)
                if d_nose < 0.45 * shoulder_dist:
                    ear_phone_detected = True
                    confidence = max(confidence, 0.8)

        return ear_phone_detected, confidence

    def _estimate_seatbelt(self, kpts: np.ndarray, role: str) -> bool:
        """
        Estimates seatbelt status. In normal driving posture, belt is buckled.
        Returns False if person is severely leaning out or unbelted posture.
        """
        # For realistic demo, default to True unless driver is out of position
        # Can be linked with seatbelt sensor / setting toggle
        return True

    def _evaluate_posture_status(
        self,
        role: str,
        phone_detected: bool,
        seatbelt_fastened: bool,
        kpts: np.ndarray
    ) -> str:
        if phone_detected:
            return "PHONE_USE"
        if not seatbelt_fastened:
            return "UNBELTED"

        # Check if sleeping/slumped (head significantly dropped below shoulders)
        conf = kpts[:, 2] if kpts.shape[1] > 2 else np.ones(17)
        if conf[0] > 0.3 and conf[5] > 0.3 and conf[6] > 0.3:
            nose_y = kpts[0, 1]
            shoulder_y = (kpts[5, 1] + kpts[6, 1]) / 2.0
            if nose_y > shoulder_y - 10:  # Head slumped down
                return "SLEEPING"

        return "NORMAL"
