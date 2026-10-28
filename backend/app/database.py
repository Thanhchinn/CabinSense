"""
CabinGuard AI - SQLite Database Module
Stores:
1. System Settings & Sensitivity Profiles
2. Calibration Profiles
3. Safety Events (Forensic audit trail with 5s MP4 clips and snapshots)
4. Event Telemetry Series
"""

import sqlite3
import json
import os
from typing import Any
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "..", "data", "cabinguard.db")
DB_PATH = os.path.abspath(DB_PATH)


class DatabaseManager:
    def __init__(self, db_path: str = DB_PATH):
        self.db_path = db_path
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        self._init_tables()

    def _get_connection(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_tables(self):
        with self._get_connection() as conn:
            cursor = conn.cursor()

            # 1. SYSTEM_SETTINGS
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS system_settings (
                id INTEGER PRIMARY KEY,
                ear_threshold REAL DEFAULT 0.22,
                microsleep_sec REAL DEFAULT 1.5,
                yawn_mar_threshold REAL DEFAULT 0.55,
                yawn_sec REAL DEFAULT 1.2,
                perclos_threshold REAL DEFAULT 0.15,
                yaw_limit REAL DEFAULT 25.0,
                pitch_limit REAL DEFAULT 18.0,
                camera_index INTEGER DEFAULT 0,
                resolution TEXT DEFAULT '1280x720',
                video_source TEXT DEFAULT 'webcam',
                mirror_mode INTEGER DEFAULT 0,
                buzzer_enabled INTEGER DEFAULT 1,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """)

            # Seed default settings if empty
            cursor.execute("SELECT COUNT(*) FROM system_settings WHERE id = 1")
            if cursor.fetchone()[0] == 0:
                cursor.execute("INSERT INTO system_settings (id) VALUES (1)")

            # 2. CALIBRATION_PROFILES
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS calibration_profiles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                profile_name TEXT NOT NULL,
                baseline_ear REAL NOT NULL,
                baseline_mar REAL NOT NULL,
                baseline_yaw REAL NOT NULL,
                baseline_pitch REAL NOT NULL,
                is_active INTEGER DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """)

            # 3. SAFETY_EVENTS (Forensic audit trail)
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS safety_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                event_type TEXT NOT NULL,
                severity TEXT NOT NULL,
                reason TEXT NOT NULL,
                video_clip_path TEXT,
                snapshot_path TEXT,
                metrics_json TEXT
            )
            """)

            # 4. EVENT_TELEMETRY_SERIES (Synchronized 10s graph data points)
            cursor.execute("""
            CREATE TABLE IF NOT EXISTS event_telemetry_series (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id INTEGER NOT NULL,
                t_offset_ms INTEGER NOT NULL,
                ear REAL,
                mar REAL,
                yaw REAL,
                pitch REAL,
                FOREIGN KEY (event_id) REFERENCES safety_events(id) ON DELETE CASCADE
            )
            """)
            conn.commit()

    def get_settings(self) -> dict[str, Any]:
        with self._get_connection() as conn:
            row = conn.execute("SELECT * FROM system_settings WHERE id = 1").fetchone()
            if row:
                return dict(row)
            return {}

    def update_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        allowed = {
            "ear_threshold", "microsleep_sec", "yawn_mar_threshold", "yawn_sec",
            "perclos_threshold", "yaw_limit", "pitch_limit", "camera_index",
            "resolution", "video_source", "mirror_mode", "buzzer_enabled"
        }
        filtered = {k: v for k, v in updates.items() if k in allowed}
        if not filtered:
            return self.get_settings()

        set_clause = ", ".join([f"{k} = ?" for k in filtered.keys()])
        values = list(filtered.values())

        with self._get_connection() as conn:
            conn.execute(
                f"UPDATE system_settings SET {set_clause}, updated_at = CURRENT_TIMESTAMP WHERE id = 1",
                values
            )
            conn.commit()
        return self.get_settings()

    def log_safety_event(
        self,
        event_type: str,
        severity: str,
        reason: str,
        metrics: dict[str, Any],
        video_clip_path: str | None = None,
        snapshot_path: str | None = None,
        telemetry_series: list[dict[str, Any]] | None = None
    ) -> int:
        timestamp = datetime.now().isoformat()
        metrics_json = json.dumps(metrics)

        with self._get_connection() as conn:
            cursor = conn.cursor()
            cursor.execute("""
            INSERT INTO safety_events (timestamp, event_type, severity, reason, video_clip_path, snapshot_path, metrics_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (timestamp, event_type, severity, reason, video_clip_path, snapshot_path, metrics_json))
            event_id = cursor.lastrowid

            if telemetry_series:
                for pt in telemetry_series:
                    cursor.execute("""
                    INSERT INTO event_telemetry_series (event_id, t_offset_ms, ear, mar, yaw, pitch)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """, (event_id, pt.get("t_offset_ms", 0), pt.get("ear", 0.0), pt.get("mar", 0.0), pt.get("yaw", 0.0), pt.get("pitch", 0.0)))

            conn.commit()
            return event_id

    def get_events(self, limit: int = 50, offset: int = 0) -> list[dict[str, Any]]:
        with self._get_connection() as conn:
            rows = conn.execute("""
            SELECT * FROM safety_events ORDER BY id DESC LIMIT ? OFFSET ?
            """, (limit, offset)).fetchall()
            results = []
            for r in rows:
                item = dict(r)
                if item.get("metrics_json"):
                    try:
                        item["metrics"] = json.loads(item["metrics_json"])
                    except (json.JSONDecodeError, TypeError):
                        item["metrics"] = {}
                results.append(item)
            return results

    def get_event_by_id(self, event_id: int) -> dict[str, Any] | None:
        with self._get_connection() as conn:
            row = conn.execute("SELECT * FROM safety_events WHERE id = ?", (event_id,)).fetchone()
            if not row:
                return None
            item = dict(row)
            if item.get("metrics_json"):
                try:
                    item["metrics"] = json.loads(item["metrics_json"])
                except (json.JSONDecodeError, TypeError):
                    item["metrics"] = {}

            series_rows = conn.execute("""
            SELECT t_offset_ms, ear, mar, yaw, pitch FROM event_telemetry_series WHERE event_id = ? ORDER BY t_offset_ms ASC
            """, (event_id,)).fetchall()
            item["telemetry_series"] = [dict(s) for s in series_rows]
            return item

    def get_calibration_profiles(self) -> list[dict[str, Any]]:
        with self._get_connection() as conn:
            rows = conn.execute("SELECT * FROM calibration_profiles ORDER BY id DESC").fetchall()
            return [dict(r) for r in rows]

    def save_calibration_profile(self, name: str, ear: float, mar: float, yaw: float, pitch: float, set_active: bool = True) -> int:
        with self._get_connection() as conn:
            cursor = conn.cursor()
            if set_active:
                cursor.execute("UPDATE calibration_profiles SET is_active = 0")
            cursor.execute("""
            INSERT INTO calibration_profiles (profile_name, baseline_ear, baseline_mar, baseline_yaw, baseline_pitch, is_active)
            VALUES (?, ?, ?, ?, ?, ?)
            """, (name, ear, mar, yaw, pitch, 1 if set_active else 0))
            conn.commit()
            return cursor.lastrowid
