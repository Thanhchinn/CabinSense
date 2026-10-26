import asyncio
import websockets
import json

async def main():
    uri = "ws://localhost:8000/ws/monitor"
    print(f"Connecting to {uri}...")
    async with websockets.connect(uri) as ws:
        for i in range(5):
            msg = await ws.recv()
            data = json.loads(msg)
            print(f"Frame #{i+1}:")
            print(f"  FPS: {data.get('fps')} | Latency: {data.get('latencyMs')} ms")
            print(f"  Driver State: {data.get('driverState')} | Reason: {data.get('alertReason')}")
            print(f"  Driver Detected: {data.get('driverDetected')} | Bbox: {data.get('driverBbox')}")
            print(f"  EAR: {data.get('ear')} | MAR: {data.get('mar')} | PERCLOS: {data.get('perclos')}")
            print(f"  Head Pose: {data.get('headPose')}")
            print(f"  Landmarks: {len(data.get('landmarks', []))} points")
            print(f"  Occupants: {len(data.get('occupants', []))} tracked")
            print("-" * 50)
            await asyncio.sleep(0.1)

if __name__ == "__main__":
    asyncio.run(main())
