"""Download and verify official model weights for CabinGuard AI.

Weights are kept out of Git to keep the repository lightweight. Each downloaded
file is verified against its pinned SHA-256 digest before being moved into place.

Usage:
    python scripts/download_weights.py               # Download missing / verify existing
    python scripts/download_weights.py --verify-only # Only verify local files
    python scripts/download_weights.py --force       # Re-download all weights
"""

from __future__ import annotations

import argparse
import hashlib
import sys
import urllib.request
from dataclasses import dataclass
from pathlib import Path

WEIGHTS_DIR = Path(__file__).resolve().parent.parent / "weights"


@dataclass(frozen=True)
class WeightAsset:
    filename: str
    url: str
    sha256: str


ASSETS: tuple[WeightAsset, ...] = (
    WeightAsset(
        filename="yolo11n-pose.pt",
        url="https://github.com/ultralytics/assets/releases/download/v8.4.0/yolo11n-pose.pt",
        sha256="869e83fcdffdc7371fa4e34cd8e51c838cc729571d1635e5141e3075e9319dc0",
    ),
    WeightAsset(
        filename="yolo11n.pt",
        url="https://github.com/ultralytics/assets/releases/download/v8.4.0/yolo11n.pt",
        sha256="0ebbc80d4a7680d14987a577cd21342b65ecfd94632bd9a8da63ae6417644ee1",
    ),
    WeightAsset(
        filename="face_landmarker.task",
        url=(
            "https://storage.googleapis.com/mediapipe-models/"
            "face_landmarker/face_landmarker/float16/1/face_landmarker.task"
        ),
        sha256="64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff",
    ),
)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download_asset(asset: WeightAsset, destination: Path) -> None:
    tmp_path = destination.with_suffix(destination.suffix + ".tmp")
    request = urllib.request.Request(asset.url, headers={"User-Agent": "CabinGuard-AI-WeightFetcher/1.0"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response, tmp_path.open("wb") as out:
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                out.write(chunk)
        actual = sha256_file(tmp_path)
        if actual != asset.sha256:
            tmp_path.unlink(missing_ok=True)
            raise RuntimeError(
                f"Checksum mismatch for {asset.filename}: expected {asset.sha256}, got {actual}"
            )
        tmp_path.replace(destination)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def ensure_weights(weights_dir: Path, *, verify_only: bool = False, force: bool = False) -> int:
    weights_dir.mkdir(parents=True, exist_ok=True)
    failures = 0

    for asset in ASSETS:
        target = weights_dir / asset.filename
        if target.exists() and not force:
            actual = sha256_file(target)
            if actual == asset.sha256:
                print(f"[OK] {asset.filename} (SHA-256 verified)")
                continue
            if verify_only:
                print(f"[FAIL] {asset.filename}: checksum mismatch ({actual})")
                failures += 1
                continue
            print(f"[WARN] {asset.filename}: checksum mismatch, re-downloading...")
        elif verify_only:
            print(f"[MISSING] {asset.filename}")
            failures += 1
            continue

        print(f"[DOWNLOAD] {asset.filename} <- {asset.url}")
        try:
            download_asset(asset, target)
            print(f"[OK] {asset.filename} downloaded and verified")
        except Exception as exc:
            print(f"[ERROR] Failed to download {asset.filename}: {exc}")
            failures += 1

    return failures


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Download and verify CabinGuard AI model weights.")
    parser.add_argument("--verify-only", action="store_true", help="Verify local files without downloading.")
    parser.add_argument("--force", action="store_true", help="Re-download all weights even if present.")
    args = parser.parse_args(argv)

    failures = ensure_weights(WEIGHTS_DIR, verify_only=args.verify_only, force=args.force)
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
