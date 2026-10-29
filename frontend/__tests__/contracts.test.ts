import { describe, it, expect } from 'vitest';
import {
  SystemStatusSchema,
  EngineSwitchResponseSchema,
  BenchmarkResponseSchema,
  BackendEventItemSchema,
  VideoAnalyzeResponseSchema,
} from '@/lib/api-client';
import { getBackendTelemetryProfile } from '@/lib/cabinguard-logic';

describe('Frontend API Contracts (Zod validation)', () => {
  it('validates a correct SystemStatus response from FastAPI', () => {
    const raw = {
      status: 'online',
      camera_active: true,
      active_clients: 1,
      device: 'GPU (CUDA)',
      model: 'YOLOv11n-Pose (2.9M params)',
      resolution: '640x480',
      fps: 30.5,
      latency_ms: 18.2,
      driver_state: 'SAFE',
      driver_detected: true,
      active_engine: 'TensorRT FP16',
      demo_mode: false,
    };

    const parsed = SystemStatusSchema.safeParse(raw);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.device).toBe('GPU (CUDA)');
      expect(parsed.data.active_engine).toBe('TensorRT FP16');
    }
  });

  it('rejects an invalid SystemStatus response with missing required fields', () => {
    const invalid = { status: 'online' };
    const parsed = SystemStatusSchema.safeParse(invalid);
    expect(parsed.success).toBe(false);
  });

  it('validates EngineSwitchResponse from FastAPI', () => {
    const raw = {
      status: 'success',
      active_engine: 'ONNX Runtime',
      device: 'GPU (CUDA)',
      latency_ms: 18.5,
    };

    const parsed = EngineSwitchResponseSchema.safeParse(raw);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.active_engine).toBe('ONNX Runtime');
    }
  });

  it('validates BenchmarkResponse format', () => {
    const raw = {
      status: 'success',
      tested_frames: 25,
      timestamp: '2026-10-29T10:00:00Z',
      results: [
        {
          engine: 'TensorRT FP16',
          device: 'NVIDIA RTX 4090',
          fps: 82.5,
          latency_total_ms: 12.1,
          latency_det_ms: 6.2,
          latency_kpt_ms: 3.5,
          latency_stgcn_ms: 2.4,
          vram_mb: 412,
          precision: 'FP16',
          oks_accuracy: 94.2,
        },
      ],
    };

    const parsed = BenchmarkResponseSchema.safeParse(raw);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.results.length).toBe(1);
      expect(parsed.data.results[0].fps).toBe(82.5);
    }
  });

  it('validates BackendEventItem with signed URLs', () => {
    const raw = {
      id: 42,
      timestamp: '2026-10-29T10:30:00Z',
      event_type: 'MICROSLEEP',
      severity: 'CRITICAL',
      reason: 'Tài xế nhắm mắt liên tục > 1.5s',
      video_clip_path: '/data/events/clip42.mp4',
      snapshot_path: '/data/snapshots/snap42.jpg',
      metrics: { ear: 0.12, perclos: 24.5 },
      telemetry_series: [],
      video_clip_url: '/api/media/events/clip42.mp4?exp=1700000000&sig=abc',
      snapshot_url: '/api/media/snapshots/snap42.jpg?exp=1700000000&sig=def',
    };

    const parsed = BackendEventItemSchema.safeParse(raw);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.id).toBe(42);
      expect(parsed.data.severity).toBe('CRITICAL');
      expect(parsed.data.video_clip_url).toContain('/api/media/events/');
    }
  });

  it('validates VideoAnalyzeResponse format', () => {
    const raw = {
      sample_id: 'sample-1',
      title: 'Tài xế vi giấc ngủ cao tốc đêm',
      total_frames: 450,
      duration_sec: 15,
      avg_fps: 30.0,
      drowsy_count: 2,
      yawn_count: 1,
      phone_count: 0,
      occupants: 1,
      ear_avg: 0.18,
      mar_avg: 0.22,
      perclos_avg: 18.5,
      markers: [
        {
          sec: 4,
          time_label: '00:04',
          label: 'Nhắm mắt liên tục',
          severity: 'CRITICAL',
          scenario: 'drowsy',
          event_id: 'EVT-01',
        },
      ],
    };

    const parsed = VideoAnalyzeResponseSchema.safeParse(raw);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.sample_id).toBe('sample-1');
      expect(parsed.data.markers.length).toBe(1);
    }
  });
});

describe('Telemetry Profile Logic', () => {
  it('returns valid profile values for TensorRT', () => {
    const profile = getBackendTelemetryProfile('TensorRT FP16');
    expect(profile.fps).toBeGreaterThan(50);
    expect(profile.totalLatencyMs).toBeLessThan(20);
  });

  it('returns valid profile values for PyTorch fallback', () => {
    const profile = getBackendTelemetryProfile('PyTorch FP32');
    expect(profile.fps).toBeGreaterThan(20);
    expect(profile.totalLatencyMs).toBeGreaterThan(25);
  });
});
