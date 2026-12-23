"""
CabinGuard AI - SQLite Database Module
Stores:
1. System Settings & Sensitivity Profiles
2. Calibration Profiles
3. Safety Events (Forensic audit trail with 5s MP4 clips and snapshots)
4. Event Telemetry Series

All event timestamps are stored as UTC ISO-8601 strings with an explicit offset
(e.g. 2026-10-28T03:14:08.123456+00:00), so ordering, retention and display are unambiguous.
"""

import sqlite3
import json
import os
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from datetime import datetime, timezone

DB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "..", "data", "cabinguard.db")
DB_PATH = os.path.abspath(DB_PATH)

# PRAGMA user_version after the one-off conversion of legacy local-time timestamps to UTC
SCHEMA_VERSION_UTC = 1


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def to_utc(value: datetime | str) -> datetime:
    """Parses/normalizes to an aware UTC datetime; naive values are taken as this machine's local time."""
    dt = datetime.fromisoformat(value) if isinstance(value, str) else value
    return dt.astimezone(timezone.utc)


def utc_iso(value: datetime) -> str:
    # Fixed width (always microseconds + offset) keeps string comparison == time comparison
    return to_utc(value).isoformat(timespec="microseconds")


class DatabaseManager:
    def __init__(self, db_path: str = DB_PATH):
        self.db_path = db_path
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        self._init_tables()

    @contextmanager
    def _get_connection(self) -> Iterator[sqlite3.Connection]:
        """Commit on success, roll back on error, and ALWAYS close the connection.
        (`with sqlite3.connect()` alone never closes it, which leaks handles and locks the file on Windows.)"""
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        try:
            with conn:
                yield conn
        finally:
            conn.close()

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
            self._migrate(cursor)

    @staticmethod
    def _migrate(cursor: sqlite3.Cursor):
        """Additive, idempotent column migrations for databases created by older versions."""
        existing = {row[1] for row in cursor.execute("PRAGMA table_info(safety_events)")}
        for column, ddl in (
            ("ended_at", "ALTER TABLE safety_events ADD COLUMN ended_at TEXT"),
            ("duration_sec", "ALTER TABLE safety_events ADD COLUMN duration_sec REAL"),
        ):
            if column not in existing:
                cursor.execute(ddl)

        # One-off: older versions stored naive local time -> convert to UTC with offset
        (version,) = cursor.execute("PRAGMA user_version").fetchone()
        if version < SCHEMA_VERSION_UTC:
            rows = cursor.execute("SELECT id, timestamp, ended_at FROM safety_events").fetchall()
            for row_id, timestamp, ended_at in rows:
                cursor.execute(
                    "UPDATE safety_events SET timestamp = ?, ended_at = ? WHERE id = ?",
                    (utc_iso(to_utc(timestamp)), utc_iso(to_utc(ended_at)) if ended_at else None, row_id),
                )
            cursor.execute(f"PRAGMA user_version = {SCHEMA_VERSION_UTC}")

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
        timestamp = utc_iso(utc_now())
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

            return event_id

    def add_telemetry_series(self, event_id: int, points: list[dict[str, Any]]):
        """Stores the per-frame curve around an event; t_offset_ms is relative to the event start."""
        if not points:
            return
        with self._get_connection() as conn:
            conn.executemany(
                "INSERT INTO event_telemetry_series (event_id, t_offset_ms, ear, mar, yaw, pitch) VALUES (?, ?, ?, ?, ?, ?)",
                [(event_id, p["t_offset_ms"], p.get("ear"), p.get("mar"), p.get("yaw"), p.get("pitch")) for p in points],
            )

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

    def close_event(self, event_id: int, ended_at: datetime):
        """Marks the end of an event episode and stores its duration."""
        with self._get_connection() as conn:
            row = conn.execute("SELECT timestamp FROM safety_events WHERE id = ?", (event_id,)).fetchone()
            if not row:
                return
            duration = max(0.0, (to_utc(ended_at) - to_utc(row["timestamp"])).total_seconds())
            conn.execute(
                "UPDATE safety_events SET ended_at = ?, duration_sec = ? WHERE id = ?",
                (utc_iso(ended_at), round(duration, 1), event_id),
            )

    def set_event_clip(self, event_id: int, video_clip_path: str | None):
        with self._get_connection() as conn:
            conn.execute("UPDATE safety_events SET video_clip_path = ? WHERE id = ?", (video_clip_path, event_id))

    def delete_events_before(self, cutoff: datetime) -> list[str]:
        """Deletes events older than `cutoff` (with their telemetry) and returns their media paths."""
        with self._get_connection() as conn:
            rows = conn.execute(
                "SELECT id, video_clip_path, snapshot_path FROM safety_events WHERE timestamp < ?",
                (utc_iso(cutoff),),
            ).fetchall()
            ids = [r["id"] for r in rows]
            if ids:
                marks = ",".join("?" * len(ids))
                conn.execute(f"DELETE FROM event_telemetry_series WHERE event_id IN ({marks})", ids)
                conn.execute(f"DELETE FROM safety_events WHERE id IN ({marks})", ids)
        return [p for r in rows for p in (r["video_clip_path"], r["snapshot_path"]) if p]

    def clear_media_reference(self, stored_path: str):
        """Detaches a media file that was removed by the disk quota from its event."""
        with self._get_connection() as conn:
            conn.execute("UPDATE safety_events SET video_clip_path = NULL WHERE video_clip_path = ?", (stored_path,))
            conn.execute("UPDATE safety_events SET snapshot_path = NULL WHERE snapshot_path = ?", (stored_path,))

    def get_active_calibration(self) -> dict[str, Any] | None:
        with self._get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM calibration_profiles WHERE is_active = 1 ORDER BY id DESC LIMIT 1"
            ).fetchone()
            return dict(row) if row else None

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
            return cursor.lastrowid
