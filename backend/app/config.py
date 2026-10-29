"""
CabinGuard AI - Runtime configuration (environment variables / backend/.env)

Secure defaults: bind to localhost only, require an API token, accept WebSocket
connections only from the local dashboard origins.
"""

import os
import secrets
from functools import cached_property

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

def parse_roi(value: str) -> tuple[float, float, float, float]:
    parts = [float(v) for v in value.split(",")]
    if len(parts) != 4:
        raise ValueError("DRIVER_ROI phải có dạng x1,y1,x2,y2")
    x1, y1, x2, y2 = parts
    if not (0.0 <= x1 < x2 <= 1.0 and 0.0 <= y1 < y2 <= 1.0):
        raise ValueError("DRIVER_ROI phải nằm trong [0, 1] với x1 < x2 và y1 < y2")
    return x1, y1, x2, y2


ENV_FILE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env")


class AppSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ENV_FILE, env_file_encoding="utf-8", extra="ignore")

    app_host: str = "127.0.0.1"
    app_port: int = Field(default=8000, ge=1, le=65535)

    # Comma-separated list, e.g. "http://localhost:3000,https://portal.example.com"
    allowed_origins: str = "http://localhost:3000,http://127.0.0.1:3000"

    # When unset, a random token is generated at startup and printed once to the console.
    api_token: SecretStr | None = None

    # HMAC key for signed media URLs; random per process when unset (URLs are short-lived anyway).
    media_url_secret: SecretStr = Field(default_factory=lambda: SecretStr(secrets.token_urlsafe(32)))
    media_url_ttl_sec: int = Field(default=300, ge=30, le=3600)

    ws_ticket_ttl_sec: int = Field(default=30, ge=5, le=300)
    max_ws_clients: int = Field(default=4, ge=1, le=64)
    # Upper bound for a single WebSocket message (a base64 JPEG frame inside JSON)
    ws_max_message_bytes: int = Field(default=1_048_576, ge=65_536, le=16_777_216)
    # Upper bound for decoded browser frames (width * height)
    max_frame_pixels: int = Field(default=1920 * 1080, ge=320 * 240)

    # DEMO_MODE enables simulated features (synthetic camera, fake benchmark/engine switch,
    # canned video analysis). Must stay off for real monitoring.
    demo_mode: bool = False

    # Evidence clips: seconds kept before and after the moment an event starts
    clip_pre_sec: float = Field(default=5.0, ge=1.0, le=15.0)
    clip_post_sec: float = Field(default=5.0, ge=0.0, le=15.0)

    # Retention: events (and their media) older than this are deleted; media folder is also
    # capped in size (oldest files removed first).
    # Driver seat region in the camera image, normalized "x1,y1,x2,y2" (0..1). Faces / bodies outside it
    # are never taken as the driver. Empty = whole frame (single-person webcam setups).
    driver_roi: str = ""

    data_retention_days: int = Field(default=30, ge=1, le=3650)
    max_media_mb: int = Field(default=5120, ge=100)
    retention_interval_sec: int = Field(default=3600, ge=60)

    @field_validator("driver_roi")
    @classmethod
    def _validate_driver_roi(cls, value: str) -> str:
        if value.strip():
            parse_roi(value)
        return value

    @cached_property
    def driver_roi_rect(self) -> tuple[float, float, float, float] | None:
        return parse_roi(self.driver_roi) if self.driver_roi.strip() else None

    @cached_property
    def allowed_origin_list(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.allowed_origins.split(",") if o.strip()]

    @cached_property
    def effective_api_token(self) -> str:
        if self.api_token is not None and self.api_token.get_secret_value():
            return self.api_token.get_secret_value()
        generated = secrets.token_urlsafe(24)
        print("=" * 60, flush=True)
        # ASCII only: a redirected Windows console (cp1252) cannot encode Vietnamese text.
        print("[CabinGuard AI] API_TOKEN is not set -> temporary access code for this run:", flush=True)
        print(f"    {generated}", flush=True)
        print("  Enter it on the dashboard, or set API_TOKEN in backend/.env", flush=True)
        print("=" * 60, flush=True)
        return generated


settings = AppSettings()
