import { describe, it, expect } from 'vitest';
import { CalibrationWsMessageSchema, LiveTelemetrySchema } from '@/lib/api-client';

// Payload shapes mirror backend/app/main.py (monitor_telemetry_ws) and app/core/pipeline.py
const perf = { fps: 24.8, totalMs: 41.2, detMs: 19.5, kptMs: 12.1, stgcnMs: 0, engine: 'PyTorch FP32' };

describe('WebSocket /ws/monitor contracts (Zod)', () => {
  it('accepts a normal telemetry frame, including null driverBbox and unknown seatbelt', () => {
    const frame = {
      frameId: 42,
      timestamp: 1793200000.123,
      perf,
      state: { level: 'SAFE', code: 'SAFE', bannerText: 'Tài xế tỉnh táo, tập trung' },
      dms: {
        faceDetected: true,
        ear: 0.301,
        earThreshold: 0.225,
        perclos60sPct: 0,
        perclosReady: false,
        perclosObservedSec: 12.4,
        mar: 0.12,
        headPose: { yaw: -3.2, pitch: -4.1, roll: 0.5, gazeStatus: 'Đang nhìn đường' },
        landmarks50: [[0.41, 0.33, 0.99]],
        driverBbox: null,
      },
      oms: {
        totalOccupants: 1,
        persons17kpts: [
          {
            trackId: 1,
            role: 'driver',
            bbox: [0.1, 0.2, 0.5, 0.9],
            keypoints: [[0.3, 0.3, 0.9]],
            seatbeltOk: null,
            phoneDetected: false,
            action: 'NORMAL',
          },
        ],
        phonesBbox: [],
      },
      frame: 'data:image/jpeg;base64,AAAA',
      frameSize: { width: 640, height: 480 },
      videoSource: 'webcam',
      cameraOk: true,
      calibration: null,
    };
    const parsed = LiveTelemetrySchema.safeParse(frame);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.dms?.driverBbox).toBeUndefined();
      expect(parsed.data.dms?.perclosReady).toBe(false);
    }
  });

  it('accepts camera-fault and camera-stopped notices (no dms / oms, null frame)', () => {
    for (const code of ['CAMERA_FAULT', 'CAMERA_STOPPED']) {
      const notice = {
        frameId: 7,
        timestamp: 1793200001,
        perf: { ...perf, fps: 0 },
        state: { level: code === 'CAMERA_FAULT' ? 'DANGER' : 'WARN', code, bannerText: 'Camera bị che' },
        frame: null,
        frameSize: null,
        videoSource: 'webcam',
        cameraOk: false,
      };
      expect(LiveTelemetrySchema.safeParse(notice).success).toBe(true);
    }
  });

  it('parses calibration progress embedded in telemetry', () => {
    const parsed = LiveTelemetrySchema.safeParse({
      perf,
      calibration: { status: 'collecting', progress: 0.4, remainingSec: 3 },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.calibration?.remainingSec).toBe(3);
  });

  it('rejects a frame with a wrong type instead of rendering garbage', () => {
    expect(LiveTelemetrySchema.safeParse({ perf: { ...perf, fps: 'fast' } }).success).toBe(false);
  });

  it('parses calibration results (ok / failed) and ignores other messages', () => {
    const ok = CalibrationWsMessageSchema.safeParse({
      type: 'calibration',
      status: 'ok',
      profileId: 3,
      profileName: 'Tài xế A',
      earBaseline: 0.31,
      earThreshold: 0.233,
      yawZero: 8.5,
      pitchZero: -4,
      samplesUsed: 120,
    });
    expect(ok.success).toBe(true);

    const failed = CalibrationWsMessageSchema.safeParse({
      type: 'calibration',
      status: 'failed',
      reason: 'Không thấy rõ khuôn mặt tài xế.',
    });
    expect(failed.success).toBe(true);

    expect(CalibrationWsMessageSchema.safeParse({ action: 'pong' }).success).toBe(false);
    expect(CalibrationWsMessageSchema.safeParse({ perf }).success).toBe(false);
  });
});
