"""
CabinGuard AI - Data retention
1. Events older than the retention period are deleted together with their clip/snapshot.
2. The media folders are capped in total size: oldest files are removed first and detached
   from their events, so the disk can never fill up.
"""

import os
from dataclasses import dataclass
from datetime import datetime, timedelta

from app.database import DatabaseManager, utc_now

# Stored media paths look like "/data/<kind>/<file>"; this maps <kind> to the folder on disk.
MediaDirs = dict[str, str]


@dataclass(frozen=True)
class RetentionReport:
    events_deleted_files: int
    quota_deleted_files: int
    freed_bytes: int


def _stored_path_to_disk(stored_path: str, media_dirs: MediaDirs) -> str | None:
    parts = stored_path.strip("/").split("/")
    if len(parts) != 3 or parts[0] != "data" or parts[1] not in media_dirs:
        return None
    return os.path.join(media_dirs[parts[1]], os.path.basename(parts[2]))


def _remove(path: str) -> int:
    try:
        size = os.path.getsize(path)
        os.remove(path)
        return size
    except FileNotFoundError:
        return 0


def run_retention(
    db: DatabaseManager,
    media_dirs: MediaDirs,
    retention_days: int,
    max_media_bytes: int,
    now: datetime | None = None,
) -> RetentionReport:
    now = now or utc_now()
    freed = 0

    # 1. Age-based: drop expired events and their files
    expired_paths = db.delete_events_before(now - timedelta(days=retention_days))
    expired_files = 0
    for stored in expired_paths:
        disk_path = _stored_path_to_disk(stored, media_dirs)
        if disk_path:
            removed = _remove(disk_path)
            freed += removed
            expired_files += 1 if removed else 0

    # 2. Size-based: cap the media folders, oldest files first
    files: list[tuple[float, int, str, str]] = []
    for kind, folder in media_dirs.items():
        for entry in os.scandir(folder):
            if entry.is_file() and not entry.name.startswith("."):
                stat = entry.stat()
                files.append((stat.st_mtime, stat.st_size, entry.path, f"/data/{kind}/{entry.name}"))
    total = sum(size for _, size, _, _ in files)
    quota_files = 0
    for _, size, disk_path, stored in sorted(files):
        if total <= max_media_bytes:
            break
        freed += _remove(disk_path)
        total -= size
        quota_files += 1
        db.clear_media_reference(stored)

    return RetentionReport(expired_files, quota_files, freed)
