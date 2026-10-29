"""
CabinGuard AI - Safety Finite State Machine (FSM)
Implements Euro NCAP 2024-2026 & CabinGuard AI safety logic:
- SAFE: Normal driver state
- WARNING:
    * Yawning continuous >= 1.2s
    * Gaze deviation / Distraction >= 1.5s
    * Unbelted occupant >= 3.0s
- CRITICAL:
    * Microsleep: EAR < 0.22 continuous >= 1.5s
    * PERCLOS (P80) >= 0.15 (15%)
    * Phone use continuous >= 1.2s
    * Combined drowsiness + distraction
- NO_FACE:
    * Driver not detected / camera occluded >= 2.0s
- CAMERA_FAULT:
    * Reported by the camera health monitor (no signal, covered lens, frozen image)

Events are recorded per EPISODE: a continuous condition produces exactly one event when it
starts; the episode closes once the condition has been absent for `episode_gap_sec`.
"""

import time
from collections.abc import Callable
from typing import Any


class SafetyFSM:
    def __init__(
        self,
        ear_threshold: float = 0.22,
        microsleep_duration: float = 1.5,
        yawn_mar_threshold: float = 0.55,
        yawn_duration: float = 1.2,
        yaw_threshold: float = 25.0,
        pitch_down_threshold: float = 18.0,
        distraction_duration: float = 1.5,
        perclos_threshold: float = 0.15,
        phone_duration: float = 1.2,
        unbelted_duration: float = 3.0,
        no_face_duration: float = 2.0,
        episode_gap_sec: float = 3.0,
        clock: Callable[[], float] = time.monotonic,
    ):
        self.ear_threshold = ear_threshold
        self.microsleep_duration = microsleep_duration
        self.yawn_mar_threshold = yawn_mar_threshold
        self.yawn_duration = yawn_duration
        self.yaw_threshold = yaw_threshold
        self.pitch_down_threshold = pitch_down_threshold
        self.distraction_duration = distraction_duration
        self.perclos_threshold = perclos_threshold
        self.phone_duration = phone_duration
        self.unbelted_duration = unbelted_duration
        self.no_face_duration = no_face_duration
        self.episode_gap_sec = episode_gap_sec
        self._clock = clock

        # Continuous condition timers (timestamp when condition started)
        self.eyes_closed_start: float | None = None
        self.yawn_start: float | None = None
        self.distraction_start: float | None = None
        self.phone_start: float | None = None
        self.unbelted_start: float | None = None
        self.no_face_start: float | None = None

        # Current episode (one recorded event per continuous condition)
        self.active_episode_type: str | None = None
        self.episode_last_seen: float = 0.0

        # Current state
        self.current_state = "SAFE"
        self.current_reason = "Tài xế tỉnh táo, tập trung"

    def update(
        self,
        driver_detected: bool,
        ear: float,
        mar: float,
        yaw: float,
        pitch: float,
        roll: float,
        perclos: float,
        phone_detected: bool,
        unbelted: bool = False
    ) -> dict[str, Any]:
        """
        Updates state and returns state decision with triggers.
        """
        now = self._clock()

        # 1. Check No Face / Occlusion
        if not driver_detected:
            if self.no_face_start is None:
                self.no_face_start = now
            no_face_elapsed = now - self.no_face_start

            self._reset_condition_timers()

            if no_face_elapsed >= self.no_face_duration:
                self.current_state = "NO_FACE"
                self.current_reason = f"Không phát hiện tài xế ({no_face_elapsed:.1f}s)"
                return self._build_result(now, should_record=True, event_type="NO_FACE", severity="HIGH")

            return self._build_result(now, should_record=False)

        # Driver is detected -> reset no_face timer
        self.no_face_start = None

        # 2. Check Eyes Closed (Microsleep)
        if ear < self.ear_threshold:
            if self.eyes_closed_start is None:
                self.eyes_closed_start = now
        else:
            self.eyes_closed_start = None

        eyes_closed_elapsed = (now - self.eyes_closed_start) if self.eyes_closed_start else 0.0

        # 3. Check Yawn
        if mar > self.yawn_mar_threshold:
            if self.yawn_start is None:
                self.yawn_start = now
        else:
            self.yawn_start = None

        yawn_elapsed = (now - self.yawn_start) if self.yawn_start else 0.0

        # 4. Check Distraction (Head Yaw / Pitch away from road)
        # pitch < 0 means head down (see dms.solve_head_pose_pnp); the threshold is a positive magnitude
        is_looking_away = abs(yaw) > self.yaw_threshold or pitch < -self.pitch_down_threshold
        if is_looking_away:
            if self.distraction_start is None:
                self.distraction_start = now
        else:
            self.distraction_start = None

        distraction_elapsed = (now - self.distraction_start) if self.distraction_start else 0.0

        # 5. Check Phone Usage
        if phone_detected:
            if self.phone_start is None:
                self.phone_start = now
        else:
            self.phone_start = None

        phone_elapsed = (now - self.phone_start) if self.phone_start else 0.0

        # 6. Check Unbelted Occupant
        if unbelted:
            if self.unbelted_start is None:
                self.unbelted_start = now
        else:
            self.unbelted_start = None

        unbelted_elapsed = (now - self.unbelted_start) if self.unbelted_start else 0.0

        # 7. Evaluate State Priorities (CRITICAL > WARNING > SAFE)

        # --- CRITICAL CHECKS ---
        # A. Microsleep (Eyes closed >= 1.5s)
        if eyes_closed_elapsed >= self.microsleep_duration:
            self.current_state = "CRITICAL"
            self.current_reason = f"Ngủ gật nguy hiểm! Nhắm mắt {eyes_closed_elapsed:.1f}s"
            return self._build_result(now, should_record=True, event_type="MICROSLEEP", severity="CRITICAL")

        # B. Phone use (>= 1.2s)
        if phone_elapsed >= self.phone_duration:
            self.current_state = "CRITICAL"
            self.current_reason = f"Sử dụng điện thoại khi lái xe ({phone_elapsed:.1f}s)"
            return self._build_result(now, should_record=True, event_type="PHONE_USE", severity="CRITICAL")

        # C. Chronic Drowsiness (PERCLOS >= 15%)
        if perclos >= self.perclos_threshold:
            self.current_state = "CRITICAL"
            self.current_reason = f"Mệt mỏi mãn tính (PERCLOS {perclos * 100:.1f}% >= {self.perclos_threshold * 100:.0f}%)"
            return self._build_result(now, should_record=True, event_type="PERCLOS_HIGH", severity="HIGH")

        # --- WARNING CHECKS ---
        # D. Distraction / Gaze deviation (>= 1.5s)
        if distraction_elapsed >= self.distraction_duration:
            self.current_state = "WARNING"
            self.current_reason = f"Mất tập trung! Nhìn lệch hướng {distraction_elapsed:.1f}s"
            return self._build_result(now, should_record=True, event_type="DISTRACTION", severity="MEDIUM")

        # E. Yawning (>= 1.2s)
        if yawn_elapsed >= self.yawn_duration:
            self.current_state = "WARNING"
            self.current_reason = f"Phát hiện ngáp ngủ ({yawn_elapsed:.1f}s)"
            return self._build_result(now, should_record=True, event_type="YAWN", severity="LOW")

        # F. Unbelted occupant (>= 3.0s continuous)
        if unbelted_elapsed >= self.unbelted_duration:
            self.current_state = "WARNING"
            self.current_reason = f"Chưa thắt dây an toàn ({unbelted_elapsed:.1f}s)!"
            return self._build_result(now, should_record=True, event_type="UNBELTED", severity="MEDIUM")

        # --- SAFE STATE ---
        self.current_state = "SAFE"
        self.current_reason = "Tài xế tỉnh táo, tập trung"
        return self._build_result(now, should_record=False)

    def report_camera_fault(self, reason: str) -> dict[str, Any]:
        """Camera cannot be trusted: monitoring is impossible, which is itself a safety event."""
        now = self._clock()
        self._reset_condition_timers()
        self.no_face_start = None
        self.current_state = "CAMERA_FAULT"
        self.current_reason = f"Lỗi camera: {reason} - KHÔNG giám sát được tài xế"
        return self._build_result(now, should_record=True, event_type="CAMERA_FAULT", severity="HIGH")

    def _is_condition_building(self, event_type: str | None) -> bool:
        onset_timers = {
            "NO_FACE": self.no_face_start,
            "MICROSLEEP": self.eyes_closed_start,
            "YAWN": self.yawn_start,
            "DISTRACTION": self.distraction_start,
            "PHONE_USE": self.phone_start,
            "UNBELTED": self.unbelted_start,
        }
        return onset_timers.get(event_type or "") is not None

    def _reset_condition_timers(self):
        self.eyes_closed_start = None
        self.yawn_start = None
        self.distraction_start = None
        self.phone_start = None
        self.unbelted_start = None

    def _build_result(
        self,
        now: float,
        should_record: bool,
        event_type: str | None = None,
        severity: str = "LOW"
    ) -> dict[str, Any]:
        can_trigger = False
        closed_episode: str | None = None
        if should_record and event_type:
            self.episode_last_seen = now
            if event_type != self.active_episode_type:
                # A different condition starts a new episode (and ends the previous one)
                closed_episode = self.active_episode_type
                self.active_episode_type = event_type
                can_trigger = True
        elif self._is_condition_building(self.active_episode_type):
            # The same condition is back but not yet past its onset duration: episode continues
            self.episode_last_seen = now
        elif self.active_episode_type and (now - self.episode_last_seen) >= self.episode_gap_sec:
            closed_episode = self.active_episode_type
            self.active_episode_type = None

        return {
            "state": self.current_state,
            "reason": self.current_reason,
            "should_trigger_event": can_trigger,
            "event_type": event_type if can_trigger else None,
            "severity": severity if can_trigger else "LOW",
            "episode_closed": closed_episode is not None,
            "closed_episode_type": closed_episode,
        }
