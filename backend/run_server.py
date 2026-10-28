"""
Runner script for CabinGuard AI FastAPI Backend
"""

import os
import sys
import uvicorn

# Ensure backend directory is in sys.path
backend_dir = os.path.dirname(os.path.abspath(__file__))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

from app.config import settings  # noqa: E402

if __name__ == "__main__":
    base = f"{settings.app_host}:{settings.app_port}"
    print("=" * 60)
    print("  CabinGuard AI - Edge AI Driver & Occupant Monitoring Server")
    print(f"  Running on: http://{base}")
    print(f"  WebSocket:  ws://{base}/ws/monitor (ticket required)")
    print(f"  API Docs:   http://{base}/docs")
    print(f"  Origins:    {', '.join(settings.allowed_origin_list)}")
    print("=" * 60)
    uvicorn.run(
        "app.main:app",
        host=settings.app_host,
        port=settings.app_port,
        log_level="info",
        reload=False,
        ws_max_size=settings.ws_max_message_bytes,
    )
