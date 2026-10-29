import { z } from 'zod';
import { clearAccessToken, getAccessToken } from './auth-token';

export const BACKEND_BASE = process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:8000';
export const BACKEND_WS_BASE = BACKEND_BASE.replace(/^http/, 'ws');

/** Thrown when the backend rejects the access code (HTTP 401). */
export class UnauthorizedError extends Error {
  constructor() {
    super('Thiếu hoặc sai mã truy cập');
    this.name = 'UnauthorizedError';
  }
}

// --- Zod Runtime Contracts (Synced with FastAPI Response Models) ---

export const SystemStatusSchema = z.object({
  status: z.string(),
  camera_active: z.boolean(),
  active_clients: z.number(),
  device: z.string(),
  model: z.string(),
  resolution: z.string(),
  fps: z.number(),
  latency_ms: z.number(),
  driver_state: z.string(),
  driver_detected: z.boolean(),
  active_engine: z.string().default('PyTorch FP32'),
  demo_mode: z.boolean().default(false),
});
export type SystemStatus = z.infer<typeof SystemStatusSchema>;

export const EngineSwitchResponseSchema = z.object({
  status: z.string(),
  active_engine: z.string(),
  device: z.string(),
  latency_ms: z.number(),
});
export type EngineSwitchResponse = z.infer<typeof EngineSwitchResponseSchema>;

export const BenchmarkResultItemSchema = z.object({
  engine: z.string(),
  device: z.string(),
  fps: z.number(),
  latency_total_ms: z.number(),
  latency_det_ms: z.number(),
  latency_kpt_ms: z.number(),
  latency_stgcn_ms: z.number(),
  vram_mb: z.number(),
  precision: z.string(),
  oks_accuracy: z.number(),
});
export type BenchmarkResultItem = z.infer<typeof BenchmarkResultItemSchema>;

export const BenchmarkResponseSchema = z.object({
  status: z.string(),
  tested_frames: z.number(),
  timestamp: z.string(),
  results: z.array(BenchmarkResultItemSchema),
});
export type BenchmarkResponse = z.infer<typeof BenchmarkResponseSchema>;

export const VideoMarkerSchema = z.object({
  sec: z.number(),
  time_label: z.string(),
  label: z.string(),
  severity: z.string(),
  scenario: z.string(),
  event_id: z.string(),
});
export type VideoMarker = z.infer<typeof VideoMarkerSchema>;

export const VideoAnalyzeResponseSchema = z.object({
  sample_id: z.string(),
  title: z.string(),
  total_frames: z.number(),
  duration_sec: z.number(),
  avg_fps: z.number(),
  drowsy_count: z.number(),
  yawn_count: z.number(),
  phone_count: z.number(),
  occupants: z.number(),
  ear_avg: z.number(),
  mar_avg: z.number(),
  perclos_avg: z.number(),
  markers: z.array(VideoMarkerSchema),
});
export type VideoAnalyzeResponse = z.infer<typeof VideoAnalyzeResponseSchema>;

export const BackendSettingsSchema = z.object({
  id: z.number().default(1),
  ear_threshold: z.number().default(0.22),
  microsleep_sec: z.number().default(1.5),
  yawn_mar_threshold: z.number().default(0.55),
  yawn_sec: z.number().default(1.2),
  perclos_threshold: z.number().default(0.15),
  yaw_limit: z.number().default(25.0),
  pitch_limit: z.number().default(18.0),
  camera_index: z.number().default(0),
  resolution: z.string().default('1280x720'),
  video_source: z.string().default('webcam'),
  mirror_mode: z.number().default(0),
  buzzer_enabled: z.number().default(1),
  updated_at: z.string().nullable().optional(),
});
export type BackendSettings = z.infer<typeof BackendSettingsSchema>;

export const BackendEventItemSchema = z.object({
  id: z.number(),
  timestamp: z.string(),
  event_type: z.string(),
  severity: z.string(),
  reason: z.string(),
  video_clip_path: z.string().nullable().optional(),
  snapshot_path: z.string().nullable().optional(),
  metrics_json: z.string().nullable().optional(),
  metrics: z.record(z.string(), z.any()).default({}),
  telemetry_series: z.array(z.record(z.string(), z.any())).default([]),
  // Episode end; null while the condition is still ongoing
  ended_at: z.string().nullable().optional(),
  duration_sec: z.number().nullable().optional(),
  // Short-lived signed links, relative to BACKEND_BASE
  video_clip_url: z.string().nullable().optional(),
  snapshot_url: z.string().nullable().optional(),
});
export type BackendEventItem = z.infer<typeof BackendEventItemSchema>;

export const CalibrationApplyResponseSchema = z.object({
  status: z.string(),
  profile_id: z.number(),
  active_thresholds: z.record(z.string(), z.number()),
});
export type CalibrationApplyResponse = z.infer<typeof CalibrationApplyResponseSchema>;

export const CameraActionResponseSchema = z.object({
  status: z.string(),
  source: z.string().nullable().optional(),
  new_source: z.string().nullable().optional(),
});
export type CameraActionResponse = z.infer<typeof CameraActionResponseSchema>;

export const WsTicketResponseSchema = z.object({
  ticket: z.string(),
  expires_in: z.number(),
});
export type WsTicketResponse = z.infer<typeof WsTicketResponseSchema>;

// --- Type-safe API Client with Resilient Fallback ---

async function requestWithTimeout<T>(
  endpoint: string,
  options?: RequestInit,
  schema?: z.ZodType<T>,
  timeoutMs = 6000
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const token = getAccessToken();

  try {
    const res = await fetch(`${BACKEND_BASE}${endpoint}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options?.headers || {}),
      },
    });

    if (res.status === 401) {
      clearAccessToken();
      throw new UnauthorizedError();
    }
    if (!res.ok) {
      throw new Error(`API HTTP Error: ${res.status} ${res.statusText}`);
    }

    const json: unknown = await res.json();
    if (schema) {
      return schema.parse(json);
    }
    return json as T;
  } finally {
    clearTimeout(timer);
  }
}

export const apiClient = {
  async getSystemStatus(): Promise<SystemStatus> {
    return requestWithTimeout('/api/system/status', { method: 'GET' }, SystemStatusSchema);
  },

  async getSettings(): Promise<BackendSettings> {
    return requestWithTimeout('/api/settings', { method: 'GET' }, BackendSettingsSchema);
  },

  async updateSettings(payload: Partial<BackendSettings>): Promise<BackendSettings> {
    return requestWithTimeout(
      '/api/settings',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
      BackendSettingsSchema
    );
  },

  async getEvents(limit = 50, offset = 0): Promise<BackendEventItem[]> {
    return requestWithTimeout(
      `/api/events?limit=${limit}&offset=${offset}`,
      { method: 'GET' },
      z.array(BackendEventItemSchema)
    );
  },

  async getEventById(id: number): Promise<BackendEventItem> {
    return requestWithTimeout(`/api/events/${id}`, { method: 'GET' }, BackendEventItemSchema);
  },

  async applyCalibration(req: {
    profile_name: string;
    baseline_ear: number;
    baseline_mar: number;
    baseline_yaw: number;
    baseline_pitch: number;
  }): Promise<CalibrationApplyResponse> {
    return requestWithTimeout(
      '/api/calibration/apply',
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
      CalibrationApplyResponseSchema
    );
  },

  async startCamera(): Promise<CameraActionResponse> {
    return requestWithTimeout('/api/camera/start', { method: 'POST' }, CameraActionResponseSchema);
  },

  async stopCamera(): Promise<CameraActionResponse> {
    return requestWithTimeout('/api/camera/stop', { method: 'POST' }, CameraActionResponseSchema);
  },

  /** One-time ticket required to open /ws/monitor (valid ~30s, single use). */
  async getWsTicket(): Promise<WsTicketResponse> {
    return requestWithTimeout('/api/ws/ticket', { method: 'POST' }, WsTicketResponseSchema);
  },

  async switchEngine(engine: string): Promise<EngineSwitchResponse> {
    return requestWithTimeout(
      '/api/engine/switch',
      {
        method: 'POST',
        body: JSON.stringify({ engine }),
      },
      EngineSwitchResponseSchema
    );
  },

  async runBenchmark(params?: {
    iterations?: number;
    resolution?: string;
    cpu_fallback?: boolean;
  }): Promise<BenchmarkResponse> {
    return requestWithTimeout(
      '/api/benchmark/run',
      {
        method: 'POST',
        body: JSON.stringify({
          iterations: params?.iterations ?? 25,
          resolution: params?.resolution ?? '640x640',
          cpu_fallback: params?.cpu_fallback ?? false,
        }),
      },
      BenchmarkResponseSchema,
      15000
    );
  },

  async analyzeVideo(sampleId = 'sample-1'): Promise<VideoAnalyzeResponse> {
    return requestWithTimeout(
      '/api/video/analyze',
      {
        method: 'POST',
        body: JSON.stringify({ sample_id: sampleId }),
      },
      VideoAnalyzeResponseSchema
    );
  },
};
