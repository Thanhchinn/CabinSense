"""
CabinGuard AI - Access control helpers
- Bearer token guard for REST endpoints
- One-time, short-lived tickets for WebSocket connections (browsers cannot set headers on WS)
- Origin allow-list check (CORS does not protect WebSockets)
- HMAC-signed, expiring URLs for forensic media (<img>/<video> cannot send headers)
"""

import hashlib
import hmac
import secrets
import threading
import time
from typing import Annotated
from urllib.parse import urlencode

from fastapi import Depends, HTTPException, WebSocket, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.config import settings

_bearer = HTTPBearer(auto_error=False)


def require_api_token(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)] = None,
) -> None:
    expected = settings.effective_api_token
    if credentials is None or not secrets.compare_digest(
        credentials.credentials.encode(), expected.encode()
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Thiếu hoặc sai mã truy cập",
            headers={"WWW-Authenticate": "Bearer"},
        )


class WsTicketStore:
    """In-memory one-time tickets. Each ticket is valid for a single WebSocket handshake."""

    def __init__(self, ttl_sec: int):
        self.ttl_sec = ttl_sec
        self._tickets: dict[str, float] = {}
        self._lock = threading.Lock()

    def issue(self) -> str:
        now = time.monotonic()
        ticket = secrets.token_urlsafe(24)
        with self._lock:
            self._tickets = {t: exp for t, exp in self._tickets.items() if exp > now}
            self._tickets[ticket] = now + self.ttl_sec
        return ticket

    def consume(self, ticket: str | None) -> bool:
        if not ticket:
            return False
        with self._lock:
            expires_at = self._tickets.pop(ticket, None)
        return expires_at is not None and expires_at > time.monotonic()


ws_tickets = WsTicketStore(ttl_sec=settings.ws_ticket_ttl_sec)


def is_origin_allowed(websocket: WebSocket) -> bool:
    origin = (websocket.headers.get("origin") or "").rstrip("/")
    return origin in settings.allowed_origin_list


# --- Signed media URLs ---

def _media_signature(kind: str, filename: str, expires_at: int) -> str:
    message = f"{kind}/{filename}:{expires_at}".encode()
    key = settings.media_url_secret.get_secret_value().encode()
    return hmac.new(key, message, hashlib.sha256).hexdigest()


def sign_media_url(kind: str, filename: str) -> str:
    expires_at = int(time.time()) + settings.media_url_ttl_sec
    query = urlencode({"exp": expires_at, "sig": _media_signature(kind, filename, expires_at)})
    return f"/api/media/{kind}/{filename}?{query}"


def verify_media_signature(kind: str, filename: str, expires_at: int, signature: str) -> bool:
    if expires_at < int(time.time()):
        return False
    return hmac.compare_digest(_media_signature(kind, filename, expires_at), signature)
