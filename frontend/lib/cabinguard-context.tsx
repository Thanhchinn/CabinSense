'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  DEFAULT_SETTINGS,
  type SystemSettings,
  type BackendEngine,
  type SafetyEventRecord,
  type SimulationScenario,
} from './cabinguard-logic';
import { apiClient, UnauthorizedError, type BackendSettings } from './api-client';
import { setAccessToken } from './auth-token';

export type BackendConnectionState = 'online' | 'checking' | 'offline_demo' | 'unauthorized';

// UI keeps PERCLOS in percent and the "head down" pitch limit as a negative angle;
// the backend FSM expects a 0..1 ratio and a positive pitch-down threshold.
function toBackendThresholds(s: SystemSettings): Partial<BackendSettings> {
  return {
    ear_threshold: s.earThreshold,
    microsleep_sec: s.microsleepDuration,
    yawn_mar_threshold: s.marThreshold,
    yawn_sec: s.yawnDuration,
    perclos_threshold: s.perclosThreshold / 100,
    yaw_limit: s.yawLimit,
    pitch_limit: Math.abs(s.pitchLimit),
  };
}

function fromBackendThresholds(remote: BackendSettings): Partial<SystemSettings> {
  return {
    earThreshold: remote.ear_threshold,
    microsleepDuration: remote.microsleep_sec,
    marThreshold: remote.yawn_mar_threshold,
    yawnDuration: remote.yawn_sec,
    perclosThreshold: Math.round(remote.perclos_threshold * 1000) / 10,
    yawLimit: remote.yaw_limit,
    pitchLimit: -Math.abs(remote.pitch_limit),
  };
}

export const INITIAL_EVENTS: SafetyEventRecord[] = [
  {
    id: 'EVT-2026-0892',
    timestamp: '22:14:08',
    dateStr: '25/10/2026',
    behavior: 'Vi giấc ngủ',
    severity: 'DANGER',
    source: 'Webcam Live',
    backend: 'TensorRT FP16',
    ear: 0.11,
    mar: 0.19,
    perclos: 24.5,
    yaw: -4.0,
    pitch: -19.4,
    roll: 1.2,
    durationSec: 2.4,
    occupantCount: 2,
    seatbeltStatus: 'Đã thắt (2/2)',
    metricsSummary: 'EAR: 0.11 | PERCLOS: 24.5%',
    scenarioType: 'drowsy',
  },
  {
    id: 'EVT-2026-0891',
    timestamp: '22:09:42',
    dateStr: '25/10/2026',
    behavior: 'Dùng điện thoại',
    severity: 'DANGER',
    source: 'Webcam Live',
    backend: 'TensorRT FP16',
    ear: 0.28,
    mar: 0.21,
    perclos: 6.2,
    yaw: -16.5,
    pitch: -22.0,
    roll: -3.1,
    durationSec: 3.8,
    occupantCount: 2,
    seatbeltStatus: 'Đã thắt (2/2)',
    metricsSummary: 'Phone Conf: 0.91 | Pitch: -22.0°',
    scenarioType: 'phone',
  },
  {
    id: 'EVT-2026-0890',
    timestamp: '21:58:19',
    dateStr: '25/10/2026',
    behavior: 'Ngáp',
    severity: 'WARN',
    source: 'Webcam Live',
    backend: 'TensorRT FP16',
    ear: 0.25,
    mar: 0.68,
    perclos: 11.4,
    yaw: -2.1,
    pitch: 2.4,
    roll: 0.4,
    durationSec: 1.9,
    occupantCount: 2,
    seatbeltStatus: 'Đã thắt (2/2)',
    metricsSummary: 'MAR: 0.68 | Lần thứ 3/5p',
    scenarioType: 'yawning',
  },
  {
    id: 'EVT-2026-0889',
    timestamp: '21:44:05',
    dateStr: '25/10/2026',
    behavior: 'Rời mắt khỏi đường',
    severity: 'WARN',
    source: 'Webcam Live',
    backend: 'ONNX Runtime',
    ear: 0.30,
    mar: 0.18,
    perclos: 5.0,
    yaw: -36.4,
    pitch: -8.2,
    roll: 4.1,
    durationSec: 2.1,
    occupantCount: 2,
    seatbeltStatus: 'Đã thắt (2/2)',
    metricsSummary: 'Yaw: -36.4° | Pitch: -8.2°',
    scenarioType: 'distracted',
  },
  {
    id: 'EVT-2026-0888',
    timestamp: '21:31:50',
    dateStr: '25/10/2026',
    behavior: 'Không cài dây an toàn',
    severity: 'WARN',
    source: 'Video Upload',
    backend: 'TensorRT FP16',
    ear: 0.31,
    mar: 0.17,
    perclos: 4.1,
    yaw: 1.2,
    pitch: 0.8,
    roll: -0.3,
    durationSec: 5.0,
    occupantCount: 4,
    seatbeltStatus: 'Ghế phụ: Chưa cài đai (!)',
    metricsSummary: 'Cabin: 4/5 người | Seatbelt: 1/2',
    scenarioType: 'unbelted',
  },
  {
    id: 'EVT-2026-0887',
    timestamp: '21:15:12',
    dateStr: '25/10/2026',
    behavior: 'Buồn ngủ',
    severity: 'DANGER',
    source: 'Video Upload',
    backend: 'TensorRT FP16',
    ear: 0.13,
    mar: 0.22,
    perclos: 21.8,
    yaw: -5.4,
    pitch: -17.8,
    roll: 2.0,
    durationSec: 2.1,
    occupantCount: 1,
    seatbeltStatus: 'Đã thắt (1/1)',
    metricsSummary: 'EAR: 0.13 | PERCLOS: 21.8%',
    scenarioType: 'drowsy',
  },
  {
    id: 'EVT-2026-0886',
    timestamp: '20:52:33',
    dateStr: '25/10/2026',
    behavior: 'Ngáp',
    severity: 'WARN',
    source: 'Video Upload',
    backend: 'PyTorch FP32',
    ear: 0.26,
    mar: 0.64,
    perclos: 9.5,
    yaw: 3.1,
    pitch: -1.2,
    roll: 0.0,
    durationSec: 1.6,
    occupantCount: 1,
    seatbeltStatus: 'Đã thắt (1/1)',
    metricsSummary: 'MAR: 0.64 | Kính gọng dày',
    scenarioType: 'yawning',
  },
  {
    id: 'EVT-2026-0885',
    timestamp: '20:39:10',
    dateStr: '25/10/2026',
    behavior: 'Dùng điện thoại',
    severity: 'DANGER',
    source: 'Video Upload',
    backend: 'ONNX Runtime',
    ear: 0.29,
    mar: 0.20,
    perclos: 5.8,
    yaw: -21.0,
    pitch: -19.5,
    roll: -2.4,
    durationSec: 3.2,
    occupantCount: 2,
    seatbeltStatus: 'Đã thắt (2/2)',
    metricsSummary: 'Phone Conf: 0.88 | Tay rời vô-lăng',
    scenarioType: 'phone',
  },
  {
    id: 'EVT-2026-0884',
    timestamp: '20:14:27',
    dateStr: '25/10/2026',
    behavior: 'Rời mắt khỏi đường',
    severity: 'WARN',
    source: 'Webcam Live',
    backend: 'TensorRT FP16',
    ear: 0.31,
    mar: 0.18,
    perclos: 4.5,
    yaw: 34.2,
    pitch: -6.1,
    roll: -1.8,
    durationSec: 1.8,
    occupantCount: 2,
    seatbeltStatus: 'Đã thắt (2/2)',
    metricsSummary: 'Yaw: +34.2° | Kéo dài 1.8s',
    scenarioType: 'distracted',
  },
  {
    id: 'EVT-2026-0883',
    timestamp: '19:48:02',
    dateStr: '25/10/2026',
    behavior: 'Ngáp',
    severity: 'WARN',
    source: 'Webcam Live',
    backend: 'TensorRT FP16',
    ear: 0.24,
    mar: 0.62,
    perclos: 10.2,
    yaw: -1.4,
    pitch: 1.5,
    roll: 0.2,
    durationSec: 1.5,
    occupantCount: 1,
    seatbeltStatus: 'Đã thắt (1/1)',
    metricsSummary: 'MAR: 0.62 | Lần thứ 1/5p',
    scenarioType: 'yawning',
  },
];

export interface CalibrationProfile {
  driverName: string;
  earBaseline: number;
  earThreshold: number;
  marBaseline: number;
  marThreshold: number;
  pitchBaseline: number;
  yawBaseline: number;
  calibratedAt: string;
}

interface CabinGuardContextValue {
  settings: SystemSettings;
  updateSettings: (newSettings: SystemSettings) => void;
  resetSettings: () => void;
  activeBackend: BackendEngine;
  setActiveBackend: (b: BackendEngine) => void;
  events: SafetyEventRecord[];
  addSafetyEvent: (ev: SafetyEventRecord) => void;
  calibrationProfile: CalibrationProfile;
  saveCalibrationProfile: (profile: CalibrationProfile) => void;
  backendConnectionState: BackendConnectionState;
  setBackendConnectionState: (state: BackendConnectionState) => void;
  systemStatus: import('./api-client').SystemStatus | null;
  checkBackendConnection: () => Promise<void>;
  submitAccessToken: (token: string) => Promise<void>;
}

const DEFAULT_CALIBRATION: CalibrationProfile = {
  driverName: 'Tài xế #01 (Mặc định)',
  earBaseline: 0.31,
  earThreshold: 0.22,
  marBaseline: 0.18,
  marThreshold: 0.60,
  pitchBaseline: -3.2,
  yawBaseline: -1.5,
  calibratedAt: '25/10/2026 21:00',
};

function getInitialSettings(): SystemSettings {
  if (typeof window === 'undefined') return DEFAULT_SETTINGS;
  try {
    const saved = localStorage.getItem('cabinguard_settings');
    if (saved) {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(saved) };
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_SETTINGS;
}

function getInitialCalibration(): CalibrationProfile {
  if (typeof window === 'undefined') return DEFAULT_CALIBRATION;
  try {
    const saved = localStorage.getItem('cabinguard_calibration');
    if (saved) {
      return { ...DEFAULT_CALIBRATION, ...JSON.parse(saved) };
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_CALIBRATION;
}

const CabinGuardContext = createContext<CabinGuardContextValue | undefined>(undefined);

export function CabinGuardProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<SystemSettings>(getInitialSettings);
  const [activeBackend, setActiveBackendState] = useState<BackendEngine>('TensorRT FP16');
  const [events, setEvents] = useState<SafetyEventRecord[]>(INITIAL_EVENTS);
  const [calibrationProfile, setCalibrationProfile] = useState<CalibrationProfile>(getInitialCalibration);
  const [backendConnectionState, setBackendConnectionState] = useState<BackendConnectionState>('checking');
  const [systemStatus, setSystemStatus] = useState<import('./api-client').SystemStatus | null>(null);

  const checkBackendConnection = async () => {
    setBackendConnectionState('checking');
    try {
      const status = await apiClient.getSystemStatus();
      setSystemStatus(status);
      setBackendConnectionState('online');
      const remote = await apiClient.getSettings().catch(() => null);
      if (remote) {
        setSettings((prev) => ({ ...prev, ...fromBackendThresholds(remote) }));
      }
    } catch (err) {
      setSystemStatus(null);
      setBackendConnectionState(err instanceof UnauthorizedError ? 'unauthorized' : 'offline_demo');
    }
  };

  const submitAccessToken = async (token: string) => {
    setAccessToken(token.trim());
    setBackendConnectionState('checking');
    try {
      await apiClient.getSystemStatus();
      // Pages fetch their data on mount: reload so every view refetches with the new token.
      window.location.reload();
    } catch (err) {
      setSystemStatus(null);
      setBackendConnectionState(err instanceof UnauthorizedError ? 'unauthorized' : 'offline_demo');
    }
  };

  useEffect(() => {
    let isMounted = true;

    // Initial check
    checkBackendConnection();

    // Background health check polling every 10s
    const pollTimer = setInterval(() => {
      if (!isMounted) return;
      apiClient
        .getSystemStatus()
        .then((status) => {
          if (!isMounted) return;
          setSystemStatus(status);
          setBackendConnectionState('online');
        })
        .catch((err) => {
          if (!isMounted) return;
          setSystemStatus(null);
          setBackendConnectionState(err instanceof UnauthorizedError ? 'unauthorized' : 'offline_demo');
        });
    }, 10000);

    // Hydrate any live recorded safety events from database
    apiClient
      .getEvents(30, 0)
      .then((backendEvents) => {
        if (isMounted && backendEvents && backendEvents.length > 0) {
          const mapped: SafetyEventRecord[] = backendEvents.map((be) => {
            const behavior: SafetyEventRecord['behavior'] =
              be.event_type === 'MICROSLEEP'
                ? 'Vi giấc ngủ'
                : be.event_type === 'YAWN'
                ? 'Ngáp'
                : be.event_type === 'PHONE_USE'
                ? 'Dùng điện thoại'
                : be.event_type === 'UNBELTED'
                ? 'Không cài dây an toàn'
                : 'Rời mắt khỏi đường';

            const scenarioType: SimulationScenario =
              be.event_type === 'MICROSLEEP'
                ? 'drowsy'
                : be.event_type === 'YAWN'
                ? 'yawning'
                : be.event_type === 'PHONE_USE'
                ? 'phone'
                : be.event_type === 'UNBELTED'
                ? 'unbelted'
                : 'distracted';

            return {
              id: `EVT-${be.id.toString().padStart(4, '0')}`,
              timestamp: be.timestamp.includes('T') ? be.timestamp.split('T')[1].slice(0, 8) : be.timestamp,
              dateStr: be.timestamp.includes('T') ? be.timestamp.split('T')[0] : '2026-10-27',
              behavior,
              severity: be.severity === 'HIGH' ? 'DANGER' : 'WARN',
              source: 'Webcam Live',
              backend: 'PyTorch FP32',
              ear: Number(be.metrics?.ear ?? 0.22),
              mar: Number(be.metrics?.mar ?? 0.18),
              perclos: Number(be.metrics?.perclos ?? 0.05),
              yaw: Number(be.metrics?.yaw ?? 0.0),
              pitch: Number(be.metrics?.pitch ?? 0.0),
              roll: Number(be.metrics?.roll ?? 0.0),
              durationSec: 2.0,
              occupantCount: Number(be.metrics?.occupants_count ?? 1),
              seatbeltStatus: 'Đã thắt',
              metricsSummary: be.reason,
              scenarioType,
            };
          });
          setEvents((prev) => [...mapped, ...prev]);
        }
      })
      .catch(() => {
        // Retain initial events if backend is not yet populated
      });

    return () => {
      isMounted = false;
      clearInterval(pollTimer);
    };
  }, []);

  const updateSettings = (newSettings: SystemSettings) => {
    setSettings(newSettings);
    setActiveBackendState(newSettings.defaultBackend);
    try {
      localStorage.setItem('cabinguard_settings', JSON.stringify(newSettings));
    } catch {
      // Ignore
    }
    // Asynchronously sync to backend FSM
    apiClient.updateSettings(toBackendThresholds(newSettings)).catch(() => {});
  };

  const resetSettings = () => {
    setSettings(DEFAULT_SETTINGS);
    try {
      localStorage.removeItem('cabinguard_settings');
    } catch {
      // Ignore
    }
    apiClient.updateSettings(toBackendThresholds(DEFAULT_SETTINGS)).catch(() => {});
  };

  const setActiveBackend = (b: BackendEngine) => {
    setActiveBackendState(b);
    apiClient.switchEngine(b).catch(() => {});
  };

  const addSafetyEvent = (ev: SafetyEventRecord) => {
    setEvents((prev) => [ev, ...prev]);
  };

  const saveCalibrationProfile = (profile: CalibrationProfile) => {
    setCalibrationProfile(profile);
    const updatedSettings: SystemSettings = {
      ...settings,
      earThreshold: profile.earThreshold,
      marThreshold: profile.marThreshold,
    };
    setSettings(updatedSettings);
    try {
      localStorage.setItem('cabinguard_calibration', JSON.stringify(profile));
      localStorage.setItem('cabinguard_settings', JSON.stringify(updatedSettings));
    } catch {
      // Ignore
    }
    // Sync calibration baseline to FastAPI
    apiClient
      .applyCalibration({
        profile_name: profile.driverName,
        baseline_ear: profile.earBaseline,
        baseline_mar: profile.marBaseline,
        baseline_yaw: profile.yawBaseline,
        baseline_pitch: profile.pitchBaseline,
      })
      .catch(() => {});
  };

  return (
    <CabinGuardContext.Provider
      value={{
        settings,
        updateSettings,
        resetSettings,
        activeBackend,
        setActiveBackend,
        events,
        addSafetyEvent,
        calibrationProfile,
        saveCalibrationProfile,
        backendConnectionState,
        setBackendConnectionState,
        systemStatus,
        checkBackendConnection,
        submitAccessToken,
      }}
    >
      {children}
    </CabinGuardContext.Provider>
  );
}

export function useCabinGuard() {
  const ctx = useContext(CabinGuardContext);
  if (!ctx) {
    throw new Error('useCabinGuard must be used within a CabinGuardProvider');
  }
  return ctx;
}
