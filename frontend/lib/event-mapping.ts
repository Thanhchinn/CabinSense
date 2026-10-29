import type { BackendEventItem } from './api-client';
import type { SafetyEventRecord, SimulationScenario } from './cabinguard-logic';

// Single source of truth for backend event codes -> UI labels (previously duplicated in 3 places,
// with CRITICAL events shown as warnings and NO_FACE / PERCLOS shown as "looking away").
const EVENT_TYPE_UI: Record<string, { behavior: SafetyEventRecord['behavior']; scenario: SimulationScenario }> = {
  MICROSLEEP: { behavior: 'Vi giấc ngủ', scenario: 'drowsy' },
  PERCLOS_HIGH: { behavior: 'Buồn ngủ', scenario: 'drowsy' },
  YAWN: { behavior: 'Ngáp', scenario: 'yawning' },
  PHONE_USE: { behavior: 'Dùng điện thoại', scenario: 'phone' },
  DISTRACTION: { behavior: 'Rời mắt khỏi đường', scenario: 'distracted' },
  UNBELTED: { behavior: 'Không cài dây an toàn', scenario: 'unbelted' },
  NO_FACE: { behavior: 'Mất dấu tài xế', scenario: 'no_face' },
  CAMERA_FAULT: { behavior: 'Lỗi camera', scenario: 'no_face' },
};

const SEVERITY_UI: Record<string, SafetyEventRecord['severity']> = {
  CRITICAL: 'DANGER',
  HIGH: 'DANGER',
  MEDIUM: 'WARN',
  LOW: 'WARN',
};

// Backend timestamps are UTC with an explicit offset; operators read local Vietnam time.
export const DISPLAY_TIME_ZONE = 'Asia/Ho_Chi_Minh';
const DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: DISPLAY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}); // -> YYYY-MM-DD
const TIME_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: DISPLAY_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
}); // -> HH:MM:SS

export function backendEventId(id: number): string {
  return `EVT-${id.toString().padStart(4, '0')}`;
}

export function mapBackendEvent(be: BackendEventItem): SafetyEventRecord {
  const ui = EVENT_TYPE_UI[be.event_type] ?? { behavior: 'Rời mắt khỏi đường', scenario: 'distracted' };
  const occurred = new Date(be.timestamp);
  const validTime = Number.isFinite(occurred.getTime());
  const metric = (key: string) => Number(be.metrics?.[key] ?? 0);

  return {
    id: backendEventId(be.id),
    timestamp: validTime ? TIME_FMT.format(occurred) : be.timestamp,
    dateStr: validTime ? DATE_FMT.format(occurred) : '',
    occurredAt: validTime ? occurred.toISOString() : undefined,
    behavior: ui.behavior,
    severity: SEVERITY_UI[be.severity] ?? 'WARN',
    source: 'Webcam Live',
    backend: 'PyTorch FP32',
    ear: metric('ear'),
    mar: metric('mar'),
    // Backend stores PERCLOS as a 0..1 ratio; the UI shows percent
    perclos: Math.round(metric('perclos') * 1000) / 10,
    yaw: metric('yaw'),
    pitch: metric('pitch'),
    roll: metric('roll'),
    durationSec: be.duration_sec ?? 0,
    occupantCount: metric('occupants_count'),
    seatbeltStatus: 'Chưa hỗ trợ',
    metricsSummary: be.reason,
    scenarioType: ui.scenario,
    ongoing: !be.ended_at,
    snapshotUrl: be.snapshot_url ?? null,
    clipUrl: be.video_clip_url ?? null,
  };
}
