/**
 * Pure domain logic & biometric calculations for CabinGuard AI (DMS & OMS)
 * Decoupled for deterministic unit testing and real-time telemetry use.
 */

export type BackendEngine = 'PyTorch FP32' | 'ONNX Runtime' | 'TensorRT FP16';
export type AlertSeverity = 'SAFE' | 'WARN' | 'DANGER';
export type SimulationScenario =
  | 'normal'
  | 'drowsy'
  | 'yawning'
  | 'distracted'
  | 'phone'
  | 'occlusion'
  | 'no_face'
  | 'unbelted';

export interface Point2D {
  x: number;
  y: number;
}

export interface Keypoint17 extends Point2D {
  name: string;
  v: 0 | 1 | 2; // 0: not labeled, 1: occluded, 2: visible
}

export interface SystemSettings {
  // Group 1: DMS
  earThreshold: number; // default 0.22 (0.15 - 0.32)
  microsleepDuration: number; // default 1.5s (0.5 - 3.0)
  perclosThreshold: number; // default 15.0% (10 - 30)
  marThreshold: number; // default 0.60 (0.40 - 0.85)
  yawnDuration: number; // default 1.2s (0.5 - 2.5)
  yawLimit: number; // default 30 deg (15 - 50)
  pitchLimit: number; // default -15 deg (-30 - -10)
  headPoseDelay: number; // default 1.5s (0.5 - 3.0)
  // Group 2: OMS
  boxConfidence: number; // default 0.50 (0.25 - 0.85)
  kptConfidence: number; // default 0.30 (0.15 - 0.75)
  seatbeltAlert: boolean; // default true
  childDetectionAlert: boolean; // default true
  // Group 3: AI Model & Hardware
  defaultBackend: BackendEngine;
  inputResolution: '640x640' | '480x480';
  enableOcclusionCompensation: boolean; // PoseC3D / Heatmap
  // Group 4: Display & Audio
  show50FaceLandmarks: boolean;
  show17OmsKeypoints: boolean;
  show3DHeadAxes: boolean;
  enableAudioAlert: boolean;
}

export const DEFAULT_SETTINGS: SystemSettings = {
  earThreshold: 0.22,
  microsleepDuration: 1.5,
  perclosThreshold: 15.0,
  marThreshold: 0.60,
  yawnDuration: 1.2,
  yawLimit: 30,
  pitchLimit: -15,
  headPoseDelay: 1.5,
  boxConfidence: 0.50,
  kptConfidence: 0.30,
  seatbeltAlert: true,
  childDetectionAlert: true,
  defaultBackend: 'TensorRT FP16',
  inputResolution: '640x640',
  enableOcclusionCompensation: true,
  show50FaceLandmarks: true,
  show17OmsKeypoints: true,
  show3DHeadAxes: true,
  enableAudioAlert: true,
};

export const EURO_NCAP_RECOMMENDED: Partial<SystemSettings> = {
  earThreshold: 0.22,
  microsleepDuration: 1.5,
  perclosThreshold: 15.0,
  marThreshold: 0.60,
  yawLimit: 30,
  pitchLimit: -15,
  boxConfidence: 0.50,
  kptConfidence: 0.30,
};

export interface SafetyEventRecord {
  id: string;
  timestamp: string; // HH:MM:SS
  dateStr: string; // DD/MM/YYYY
  behavior:
    | 'Vi giấc ngủ'
    | 'Buồn ngủ'
    | 'Ngáp'
    | 'Rời mắt khỏi đường'
    | 'Dùng điện thoại'
    | 'Không cài dây an toàn'
    | 'Mất dấu tài xế'
    | 'Lỗi camera';
  severity: 'DANGER' | 'WARN';
  source: 'Webcam Live' | 'Video Upload';
  backend: BackendEngine;
  ear: number;
  mar: number;
  perclos: number;
  yaw: number;
  pitch: number;
  roll: number;
  durationSec: number;
  occupantCount: number;
  seatbeltStatus: string;
  metricsSummary: string;
  scenarioType: SimulationScenario;
  /** Backend events only: absolute time (ISO, UTC) the event started */
  occurredAt?: string;
  /** Backend events only: the condition is still ongoing (episode not closed yet) */
  ongoing?: boolean;
  /** Backend events only: short-lived signed media links, relative to the backend URL */
  snapshotUrl?: string | null;
  clipUrl?: string | null;
}

/**
 * Euclidean distance between 2 points
 */
export function distance2D(p1: Point2D, p2: Point2D): number {
  const dx = p1.x - p2.x;
  const dy = p1.y - p2.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Calculate Eye Aspect Ratio (EAR) from 6 eye contour points [p1..p6]
 * EAR = (||p2 - p6|| + ||p3 - p5||) / (2 * ||p1 - p4||)
 */
export function calculateEAR(points: [Point2D, Point2D, Point2D, Point2D, Point2D, Point2D]): number {
  const [p1, p2, p3, p4, p5, p6] = points;
  const vertical1 = distance2D(p2, p6);
  const vertical2 = distance2D(p3, p5);
  const horizontal = distance2D(p1, p4);
  if (horizontal <= 1e-6) return 0;
  return Number(((vertical1 + vertical2) / (2.0 * horizontal)).toFixed(3));
}

/**
 * Calculate Mouth Aspect Ratio (MAR) from 8 mouth points
 * Using vertical inner lip distances divided by horizontal mouth corner distance
 */
export function calculateMAR(
  leftCorner: Point2D,
  rightCorner: Point2D,
  topInner: Point2D,
  bottomInner: Point2D
): number {
  const horiz = distance2D(leftCorner, rightCorner);
  if (horiz <= 1e-6) return 0;
  const vert = distance2D(topInner, bottomInner);
  return Number((vert / horiz).toFixed(3));
}

/**
 * Calculate PERCLOS (% of frames in a rolling window where eye is closed >= 80%, i.e., EAR < threshold)
 */
export function calculatePERCLOS(earSamples: number[], earThreshold: number): number {
  if (earSamples.length === 0) return 0;
  const closedCount = earSamples.filter((val) => val < earThreshold).length;
  return Number(((closedCount / earSamples.length) * 100).toFixed(1));
}

/**
 * Calibration logic: Given 150 EAR samples, remove blink outliers using 90th percentile
 * and compute personal threshold = 0.75 * earBaseline
 */
export function computeCalibrationBaseline(earSamples: number[]): {
  earBaseline: number;
  earThreshold: number;
} {
  if (earSamples.length === 0) {
    return { earBaseline: 0.32, earThreshold: 0.24 };
  }
  const sorted = [...earSamples].sort((a, b) => a - b);
  const idx90 = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9));
  const earBaseline = Number(sorted[idx90].toFixed(2));
  const earThreshold = Number((earBaseline * 0.75).toFixed(2));
  return { earBaseline, earThreshold };
}

/**
 * Validate settings for extreme threshold warnings (as specified on Page 13)
 */
export function validateSettingsWarnings(settings: SystemSettings): string[] {
  const warnings: string[] = [];
  if (settings.earThreshold > 0.30) {
    warnings.push('Lưu ý: Ngưỡng EAR > 0.30 có thể gây báo động giả khi chớp mắt bình thường.');
  } else if (settings.earThreshold < 0.16) {
    warnings.push('Lưu ý: Ngưỡng EAR < 0.16 quá thấp, có thể bỏ sót trạng thái nhắm mắt vi giấc ngủ.');
  }
  if (settings.perclosThreshold > 25) {
    warnings.push('Lưu ý: Ngưỡng PERCLOS > 25% có độ trễ cảnh báo cao so với chuẩn Euro NCAP (15%).');
  }
  return warnings;
}

/**
 * Evaluate driver & cabin telemetry state to return overall AlertSeverity and banner text
 */
export function evaluateCabinAlertState(
  telemetry: {
    ear: number;
    perclos: number;
    mar: number;
    yaw: number;
    pitch: number;
    eyeClosedDuration: number;
    yawnDuration: number;
    distractedDuration: number;
    phoneDetected: boolean;
    faceDetected: boolean;
    passengerSeatbeltOk: boolean;
  },
  settings: SystemSettings
): { severity: AlertSeverity; message: string; code: string } {
  if (!telemetry.faceDetected) {
    return {
      severity: 'WARN',
      message: 'CHÚ Ý: Không nhận diện được khuôn mặt tài xế (Mất dấu mắt > 2.0s)',
      code: 'NO_FACE',
    };
  }

  if (
    telemetry.eyeClosedDuration >= settings.microsleepDuration ||
    telemetry.perclos > settings.perclosThreshold
  ) {
    return {
      severity: 'DANGER',
      message: `NGUY HIỂM: TÀI XẾ BUỒN NGỦ — YÊU CẦU TẬP TRUNG NGAY! (PERCLOS ${telemetry.perclos.toFixed(1)}%)`,
      code: 'DROWSY',
    };
  }

  if (telemetry.phoneDetected) {
    return {
      severity: 'DANGER',
      message: 'CẢNH BÁO ĐỎ: PHÁT HIỆN SỬ DỤNG ĐIỆN THOẠI KHI LÁI XE!',
      code: 'PHONE',
    };
  }

  if (telemetry.mar > settings.marThreshold && telemetry.yawnDuration >= settings.yawnDuration) {
    return {
      severity: 'WARN',
      message: `CHÚ Ý: Phát hiện dấu hiệu mệt mỏi / Ngáp liên tục (MAR ${telemetry.mar.toFixed(2)})`,
      code: 'YAWN',
    };
  }

  if (
    (Math.abs(telemetry.yaw) > settings.yawLimit || telemetry.pitch < settings.pitchLimit) &&
    telemetry.distractedDuration >= settings.headPoseDelay
  ) {
    return {
      severity: 'WARN',
      message: `CHÚ Ý: Tài xế rời mắt khỏi hướng đường (Yaw ${telemetry.yaw > 0 ? '+' : ''}${telemetry.yaw.toFixed(0)}°)`,
      code: 'DISTRACTED',
    };
  }

  if (settings.seatbeltAlert && !telemetry.passengerSeatbeltOk) {
    return {
      severity: 'WARN',
      message: 'CHÚ Ý OMS: Hành khách ghế phụ chưa cài dây an toàn!',
      code: 'UNBELTED',
    };
  }

  return {
    severity: 'SAFE',
    message: 'TRẠNG THÁI AN TOÀN: Tài xế tỉnh táo & tập trung',
    code: 'SAFE',
  };
}

/**
 * Get performance metrics for each inference backend engine
 */
export function getBackendTelemetryProfile(backend: BackendEngine) {
  switch (backend) {
    case 'PyTorch FP32':
      return {
        fps: 28.4,
        totalLatencyMs: 35.2,
        detMs: 14.2,
        kptMs: 13.8,
        stgcnMs: 5.1,
        postMs: 2.1,
        gpuUtil: 68,
        vramMb: 1420,
        weightSizeMb: 48.6,
        oksAccuracy: 99.9,
        speedup: 1.0,
      };
    case 'ONNX Runtime':
      return {
        fps: 52.1,
        totalLatencyMs: 19.2,
        detMs: 7.4,
        kptMs: 7.6,
        stgcnMs: 2.8,
        postMs: 1.4,
        gpuUtil: 49,
        vramMb: 680,
        weightSizeMb: 24.4,
        oksAccuracy: 99.8,
        speedup: 1.8,
      };
    case 'TensorRT FP16':
    default:
      return {
        fps: 58.4,
        benchmarkPeakFps: 94.6,
        totalLatencyMs: 17.1,
        benchmarkLatencyMs: 10.5,
        detMs: 4.2,
        kptMs: 6.8,
        stgcnMs: 3.1,
        postMs: 1.0,
        gpuUtil: 34,
        vramMb: 410,
        weightSizeMb: 12.8,
        oksAccuracy: 99.8,
        speedup: 3.3,
      };
  }
}

/**
 * Filter safety events by search query, behavior, severity, and source
 */
export function filterSafetyEvents(
  events: SafetyEventRecord[],
  filters: {
    query?: string;
    behavior?: string;
    severity?: 'ALL' | 'DANGER' | 'WARN';
    source?: 'ALL' | 'Webcam Live' | 'Video Upload';
  }
): SafetyEventRecord[] {
  return events.filter((ev) => {
    if (filters.query && filters.query.trim() !== '') {
      const q = filters.query.trim().toLowerCase();
      const matchId = ev.id.toLowerCase().includes(q);
      const matchBehavior = ev.behavior.toLowerCase().includes(q);
      if (!matchId && !matchBehavior) return false;
    }
    if (filters.behavior && filters.behavior !== 'Tất cả' && ev.behavior !== filters.behavior) {
      return false;
    }
    if (filters.severity && filters.severity !== 'ALL' && ev.severity !== filters.severity) {
      return false;
    }
    if (filters.source && filters.source !== 'ALL' && ev.source !== filters.source) {
      return false;
    }
    return true;
  });
}

/**
 * Convert events array to CSV string for export
 */
export function eventsToCSV(events: SafetyEventRecord[]): string {
  const headers = [
    'Mã SK',
    'Ngày',
    'Thời điểm',
    'Loại hành vi',
    'Mức độ',
    'Nguồn',
    'Backend',
    'EAR',
    'PERCLOS (%)',
    'MAR',
    'Yaw (deg)',
    'Pitch (deg)',
    'Thời lượng (s)',
  ];
  const rows = events.map((e) => [
    e.id,
    e.dateStr,
    e.timestamp,
    `"${e.behavior}"`,
    e.severity === 'DANGER' ? 'Nguy hiểm' : 'Chú ý',
    `"${e.source}"`,
    `"${e.backend}"`,
    e.ear,
    e.perclos,
    e.mar,
    e.yaw,
    e.pitch,
    e.durationSec,
  ]);
  return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
}

/**
 * Live Telemetry interfaces received from Backend WebSocket (/ws/monitor)
 */
export interface LiveKeypoint2D {
  x: number; // 0..1 normalized coordinate or pixel coordinate
  y: number;
  conf: number;
}

export interface LivePersonKeypoints {
  trackId: number;
  role: 'driver' | 'passenger';
  bbox: [number, number, number, number]; // [x1, y1, x2, y2]
  keypoints: Array<[number, number, number]>; // 17 COCO keypoints: [x, y, v]
  /** null = unknown (seatbelt detection not implemented yet) */
  seatbeltOk: boolean | null;
  action?: string;
}

export interface LiveTelemetryPayload {
  frameId?: number;
  timestamp?: number;
  perf?: {
    fps: number;
    totalMs: number;
    detMs: number;
    kptMs: number;
    stgcnMs?: number;
    engine?: string;
    gpuUtilPct?: number;
  };
  state?: {
    level: 'SAFE' | 'WARN' | 'DANGER' | 'CRITICAL';
    code?: string;
    bannerText?: string;
    colorHex?: string;
  };
  dms?: {
    faceDetected: boolean;
    ear: number;
    earThreshold?: number;
    perclos60sPct: number;
    mar: number;
    yawnCount5m?: number;
    headPose: { yaw: number; pitch: number; roll: number; gazeStatus?: string };
    landmarks50?: Array<[number, number, number]>; // 50 facial landmarks: [x, y, conf]
    driverBbox?: [number, number, number, number];
  };
  oms?: {
    totalOccupants: number;
    seats?: Record<string, { occupied: boolean; seatbelt?: boolean; action?: string }>;
    persons17kpts?: LivePersonKeypoints[];
    phonesBbox?: Array<[number, number, number, number]>;
  };
  latestEvent?: SafetyEventRecord;
  /** JPEG data URL of the camera frame processed by the backend (data:image/jpeg;base64,...) */
  frame?: string | null;
  frameSize?: { width: number; height: number } | null;
  videoSource?: string;
  /** false while the backend reports a camera fault (no signal, covered, frozen) */
  cameraOk?: boolean;
}

