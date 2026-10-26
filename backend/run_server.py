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

if __name__ == "__main__":
    print("=" * 60)
    print("  CabinGuard AI - Edge AI Driver & Occupant Monitoring Server")
    print("  Running on: http://localhost:8000")
    print("  WebSocket:  ws://localhost:8000/ws/monitor")
    print("  API Docs:   http://localhost:8000/docs")
    print("=" * 60)
    uvicorn.run("app.main:app", host="0.0.0.0", port=8000, log_level="info", reload=False)
