'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import {
  Camera,
  CameraOff,
  Sliders,
  Volume2,
  VolumeX,
  Aperture,
  AlertTriangle,
  ShieldCheck,
  Siren,
  Lock,
  Loader2,
  Eye,
  Upload,
  Settings,
  X,
} from 'lucide-react';
import CabinHudCanvas from '@/components/CabinHudCanvas';
import { useCabinGuard } from '@/lib/cabinguard-context';
import { apiClient, BACKEND_BASE, BACKEND_WS_BASE } from '@/lib/api-client';
import { DEMO_MODE } from '@/lib/demo-mode';
import {
  getBackendTelemetryProfile,
  evaluateCabinAlertState,
  type BackendEngine,
  type SimulationScenario,
  type SafetyEventRecord,
  type LiveTelemetryPayload,
} from '@/lib/cabinguard-logic';

const SCENARIO_PRESETS: {
  id: SimulationScenario;
  label: string;
  desc: string;
}[] = [
  { id: 'normal', label: '1. Bình thường (An toàn)', desc: 'Tài xế tỉnh táo, mắt mở chuẩn' },
  { id: 'drowsy', label: '2. Buồn ngủ (Nguy hiểm)', desc: 'EAR < 0.22 (>1.5s), PERCLOS 22.4%' },
  { id: 'phone', label: '3. Dùng điện thoại (Đỏ)', desc: 'Phát hiện Cell Phone + Tay rời vô-lăng' },
  { id: 'yawning', label: '4. Ngáp mệt mỏi (Chú ý)', desc: 'MAR = 0.68 kéo dài > 1.2s' },
  { id: 'distracted', label: '5. Quay đầu lệch (Chú ý)', desc: 'Yaw = -34° nhìn lệch > 1.5s' },
  { id: 'unbelted', label: '6. Quên cài dây đai OMS', desc: 'Ghế phụ chưa cài dây an toàn' },
  { id: 'occlusion', label: '7. Đeo kính / Che khuất', desc: 'Bật bù che khuất PoseC3D/Heatmap' },
  { id: 'no_face', label: '8. Mất dấu khuôn mặt', desc: 'Không trích xuất được 50 điểm mặt' },
];


// Shown in real mode when no telemetry has arrived: neutral values, never simulated ones
const NO_DATA_METRICS = {
  ear: 0,
  perclos: 0,
  mar: 0,
  yaw: 0,
  pitch: 0,
  roll: 0,
  eyeClosedDuration: 0,
  yawnDuration: 0,
  distractedDuration: 0,
  phoneDetected: false,
  faceDetected: false,
  passengerSeatbeltOk: true,
  gazeLabel: '—',
  handsOnWheel: true,
};

function countRecentEvents(
  events: SafetyEventRecord[],
  behavior: SafetyEventRecord['behavior'],
  windowMs: number
): number {
  const now = Date.now();
  return events.filter((ev) => {
    if (ev.behavior !== behavior) return false;
    const at = new Date(ev.occurredAt ?? `${ev.dateStr}T${ev.timestamp}`).getTime();
    return Number.isFinite(at) && now - at <= windowMs;
  }).length;
}

export default function LiveMonitorPage() {
  const {
    settings,
    updateSettings,
    activeBackend,
    setActiveBackend,
    events,
    addSafetyEvent,
    calibrationProfile,
  } = useCabinGuard();

  const [cameraDevice, setCameraDevice] = useState('USB IR Cabin Cam #0');
  const [cameraState, setCameraState] = useState<'running' | 'idle' | 'warmup' | 'permission_denied'>('idle');
  const [scenario, setScenario] = useState<SimulationScenario>('normal');
  const [audioEnabled, setAudioEnabled] = useState(settings.enableAudioAlert);
  const [snapshotToast, setSnapshotToast] = useState<string | null>(null);
  const [selectedSnapshotEvent, setSelectedSnapshotEvent] = useState<SafetyEventRecord | null>(null);

  // Layer toggles synced with settings
  const [show50Face, setShow50Face] = useState(settings.show50FaceLandmarks);
  const [show17Oms, setShow17Oms] = useState(settings.show17OmsKeypoints);
  const [show3DAxes, setShow3DAxes] = useState(settings.show3DHeadAxes);

  // Live jitter & sparkline history
  const [earHistory, setEarHistory] = useState<number[]>([
    0.31, 0.31, 0.30, 0.32, 0.31, 0.29, 0.31, 0.32, 0.31, 0.31,
  ]);
  const [yawnCount, setYawnCount] = useState(0);
  const [useRealWebcam, setUseRealWebcam] = useState(false);
  const [mirrorMode, setMirrorMode] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [liveTelemetry, setLiveTelemetry] = useState<LiveTelemetryPayload | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  // Off-DOM <img> that receives JPEG frames from the backend; the HUD canvas draws it every frame
  const frameImgRef = useRef<HTMLImageElement | null>(null);

  const backendProfile = getBackendTelemetryProfile(activeBackend);

  useEffect(() => {
    const img = new Image();
    img.decoding = 'async';
    frameImgRef.current = img;
    return () => {
      frameImgRef.current = null;
    };
  }, []);

  // Release browser webcam tracks if the user leaves the page
  useEffect(() => {
    const video = videoRef.current;
    return () => {
      const stream = video?.srcObject as MediaStream | null;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // Connect to Python Backend WebSocket (/ws/monitor) whenever camera is running.
  useEffect(() => {
    if (cameraState !== 'running') {
      return;
    }

    let ws: WebSocket | null = null;
    let reconnectTimeout: NodeJS.Timeout | null = null;
    let isMounted = true;

    const initWebSocket = async () => {
      if (!isMounted) return;
      try {
        const mode = useRealWebcam ? 'client' : 'server';
        // The backend only accepts the handshake with a fresh one-time ticket.
        const { ticket } = await apiClient.getWsTicket();
        if (!isMounted) return;
        ws = new WebSocket(
          `${BACKEND_WS_BASE}/ws/monitor?mode=${mode}&ticket=${encodeURIComponent(ticket)}`
        );

        ws.onopen = () => {
          if (isMounted) {
            wsRef.current = ws;
            setWsConnected(true);
          }
        };

        ws.onmessage = (event) => {
          if (!isMounted) return;
          try {
            const data: LiveTelemetryPayload = JSON.parse(event.data);
            if (!data.dms && !data.perf) return; // e.g. pong messages
            const { frame, ...telemetry } = data;
            if (frame && frameImgRef.current) {
              frameImgRef.current.src = frame;
            }
            setLiveTelemetry(telemetry);
          } catch {
            // ignore malformed frame
          }
        };

        ws.onclose = () => {
          if (isMounted) {
            wsRef.current = null;
            setWsConnected(false);
            reconnectTimeout = setTimeout(() => void initWebSocket(), 3000);
          }
        };

        ws.onerror = () => {
          if (isMounted) {
            wsRef.current = null;
            setWsConnected(false);
            ws?.close();
          }
        };
      } catch {
        if (isMounted) {
          wsRef.current = null;
          setWsConnected(false);
          reconnectTimeout = setTimeout(() => void initWebSocket(), 3000);
        }
      }
    };

    void initWebSocket();

    return () => {
      isMounted = false;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
      wsRef.current = null;
      setWsConnected(false);
      setLiveTelemetry(null);
      if (frameImgRef.current) frameImgRef.current.removeAttribute('src');
    };
  }, [cameraState, useRealWebcam]);

  // Frame streaming loop: When using browser webcam, stream frames to Python Backend WebSocket for live Edge AI inference
  useEffect(() => {
    if (!useRealWebcam || cameraState !== 'running' || !wsConnected) {
      return;
    }

    const video = videoRef.current;
    if (!video) return;

    let animId: number;
    let lastSendTime = 0;
    const sendIntervalMs = 66; // ~15 FPS: optimal for live MediaPipe + YOLO without network lag

    const offscreen = document.createElement('canvas');
    offscreen.width = 480;
    offscreen.height = 360;
    const offscreenCtx = offscreen.getContext('2d', { willReadFrequently: true });

    const streamLoop = (now: number) => {
      animId = requestAnimationFrame(streamLoop);
      if (now - lastSendTime < sendIntervalMs) {
        return;
      }

      if (
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        wsRef.current &&
        wsRef.current.readyState === WebSocket.OPEN &&
        offscreenCtx
      ) {
        lastSendTime = now;
        try {
          offscreenCtx.drawImage(video, 0, 0, 480, 360);
          const dataUrl = offscreen.toDataURL('image/jpeg', 0.55);
          wsRef.current.send(JSON.stringify({ action: 'frame', image: dataUrl }));
        } catch {
          // ignore transient frame capture error
        }
      }
    };

    animId = requestAnimationFrame(streamLoop);

    return () => {
      cancelAnimationFrame(animId);
    };
  }, [useRealWebcam, cameraState, wsConnected]);

  // Compute live biometric values: Use Live Telemetry if AI Backend is connected, else fallback to mock scenario
  const mockMetrics = (() => {
    switch (scenario) {
      case 'drowsy':
        return {
          ear: 0.14,
          perclos: 22.4,
          mar: 0.21,
          yaw: -4.0,
          pitch: -18.0,
          roll: 2.0,
          eyeClosedDuration: 1.8,
          yawnDuration: 0,
          distractedDuration: 0,
          phoneDetected: false,
          faceDetected: true,
          passengerSeatbeltOk: true,
          gazeLabel: 'Cúi đầu / Nhắm mắt',
          handsOnWheel: true,
        };
      case 'phone':
        return {
          ear: 0.28,
          perclos: 6.4,
          mar: 0.20,
          yaw: -16.5,
          pitch: -21.0,
          roll: -2.5,
          eyeClosedDuration: 0,
          yawnDuration: 0,
          distractedDuration: 1.9,
          phoneDetected: true,
          faceDetected: true,
          passengerSeatbeltOk: true,
          gazeLabel: 'Nhìn xuống điện thoại',
          handsOnWheel: false,
        };
      case 'yawning':
        return {
          ear: 0.25,
          perclos: 10.8,
          mar: 0.68,
          yaw: -2.1,
          pitch: 2.5,
          roll: 0.5,
          eyeClosedDuration: 0,
          yawnDuration: 1.6,
          distractedDuration: 0,
          phoneDetected: false,
          faceDetected: true,
          passengerSeatbeltOk: true,
          gazeLabel: 'Đang ngáp (Lần thứ 3/5p)',
          handsOnWheel: true,
        };
      case 'distracted':
        return {
          ear: 0.30,
          perclos: 5.2,
          mar: 0.19,
          yaw: -34.0,
          pitch: -12.0,
          roll: 2.0,
          eyeClosedDuration: 0,
          yawnDuration: 0,
          distractedDuration: 1.8,
          phoneDetected: false,
          faceDetected: true,
          passengerSeatbeltOk: true,
          gazeLabel: 'Quay phải (> 30°)',
          handsOnWheel: true,
        };
      case 'unbelted':
        return {
          ear: 0.31,
          perclos: 4.5,
          mar: 0.18,
          yaw: -2.0,
          pitch: 1.2,
          roll: -0.4,
          eyeClosedDuration: 0,
          yawnDuration: 0,
          distractedDuration: 0,
          phoneDetected: false,
          faceDetected: true,
          passengerSeatbeltOk: false,
          gazeLabel: 'Đang nhìn đường',
          handsOnWheel: true,
        };
      case 'occlusion':
        return {
          ear: 0.29,
          perclos: 5.8,
          mar: 0.19,
          yaw: -3.5,
          pitch: 1.0,
          roll: -0.5,
          eyeClosedDuration: 0,
          yawnDuration: 0,
          distractedDuration: 0,
          phoneDetected: false,
          faceDetected: true,
          passengerSeatbeltOk: true,
          gazeLabel: 'Đang nhìn đường (Bù kính)',
          handsOnWheel: true,
        };
      case 'no_face':
        return {
          ear: 0,
          perclos: 4.2,
          mar: 0,
          yaw: -78.0,
          pitch: -25.0,
          roll: 8.0,
          eyeClosedDuration: 0,
          yawnDuration: 0,
          distractedDuration: 2.4,
          phoneDetected: false,
          faceDetected: false,
          passengerSeatbeltOk: true,
          gazeLabel: 'Mất dấu khuôn mặt (>75°)',
          handsOnWheel: true,
        };
      case 'normal':
      default:
        return {
          ear: calibrationProfile.earBaseline || 0.31,
          perclos: 4.2,
          mar: 0.19,
          yaw: -3.2,
          pitch: 1.8,
          roll: -0.5,
          eyeClosedDuration: 0,
          yawnDuration: 0,
          distractedDuration: 0,
          phoneDetected: false,
          faceDetected: true,
          passengerSeatbeltOk: true,
          gazeLabel: 'Đang nhìn đường',
          handsOnWheel: true,
        };
    }
  })();

  const hasLiveTelemetry = wsConnected && liveTelemetry !== null;
  const currentMetrics =
    wsConnected && liveTelemetry?.dms
      ? {
          ear: liveTelemetry.dms.ear,
          perclos: liveTelemetry.dms.perclos60sPct,
          mar: liveTelemetry.dms.mar,
          yaw: liveTelemetry.dms.headPose.yaw,
          pitch: liveTelemetry.dms.headPose.pitch,
          roll: liveTelemetry.dms.headPose.roll,
          eyeClosedDuration:
            liveTelemetry.dms.ear < (calibrationProfile.earThreshold || 0.22) ? 1.6 : 0,
          yawnDuration: liveTelemetry.dms.mar > 0.6 ? 1.4 : 0,
          distractedDuration: Math.abs(liveTelemetry.dms.headPose.yaw) > 30 ? 1.8 : 0,
          phoneDetected:
            (liveTelemetry.oms?.phonesBbox && liveTelemetry.oms.phonesBbox.length > 0) || false,
          faceDetected: liveTelemetry.dms.faceDetected,
          passengerSeatbeltOk: true,
          gazeLabel:
            liveTelemetry.dms.headPose.gazeStatus ||
            (liveTelemetry.dms.faceDetected ? 'Đang nhìn đường' : 'Mất dấu mặt'),
          handsOnWheel: true,
        }
      : DEMO_MODE
      ? mockMetrics
      : NO_DATA_METRICS;

  // The backend FSM is the single authority for the alert state; the browser-side evaluation
  // is only used for the DEMO simulator.
  const backendState = hasLiveTelemetry ? liveTelemetry?.state : undefined;
  const alertEvaluation: { severity: 'SAFE' | 'WARN' | 'DANGER'; message: string } = backendState
    ? {
        severity:
          backendState.level === 'DANGER' || backendState.level === 'CRITICAL'
            ? 'DANGER'
            : backendState.level === 'WARN'
            ? 'WARN'
            : 'SAFE',
        message: backendState.bannerText ?? backendState.code ?? '',
      }
    : DEMO_MODE
    ? evaluateCabinAlertState(currentMetrics, settings)
    : {
        severity: 'WARN',
        message: wsConnected
          ? 'Đang chờ dữ liệu từ máy chủ AI...'
          : 'Chưa kết nối máy chủ AI – hệ thống KHÔNG giám sát tài xế',
      };
  const liveFps = hasLiveTelemetry ? liveTelemetry?.perf?.fps ?? 0 : DEMO_MODE ? backendProfile.fps : 0;
  const liveTotalMs = hasLiveTelemetry
    ? liveTelemetry?.perf?.totalMs ?? 0
    : DEMO_MODE
    ? backendProfile.totalLatencyMs
    : 0;
  const yawnsLast5Min = DEMO_MODE ? yawnCount : countRecentEvents(events, 'Ngáp', 5 * 60 * 1000);

  // Update sparkline every 800ms when camera is running
  useEffect(() => {
    if (cameraState !== 'running') return;
    const interval = setInterval(() => {
      setEarHistory((prev) => {
        const jitter = DEMO_MODE ? (Math.random() - 0.5) * 0.014 : 0;
        const nextVal =
          (DEMO_MODE ? scenario === 'no_face' : !currentMetrics.faceDetected)
            ? 0
            : Number(Math.max(0.08, currentMetrics.ear + jitter).toFixed(2));
        return [...prev.slice(1), nextVal];
      });
    }, 800);
    return () => clearInterval(interval);
  }, [cameraState, scenario, currentMetrics.ear, currentMetrics.faceDetected]);

  // Handle hot-swap backend engine with realistic warm-up or instant switch
  const handleSelectBackend = (engine: BackendEngine) => {
    setActiveBackend(engine);
  };

  // Handle scenario selection & auto-push event to Live Event Stream when violation is triggered
  const handleSelectScenario = (nextScenario: SimulationScenario) => {
    setScenario(nextScenario);
    if (nextScenario === 'yawning') {
      setYawnCount(3);
    } else if (nextScenario === 'normal') {
      setYawnCount(0);
    }

    if (['drowsy', 'phone', 'yawning', 'distracted', 'unbelted'].includes(nextScenario)) {
      const now = new Date();
      const timeStr = now.toTimeString().slice(0, 8);
      const idNum = 893 + (events.length % 90);
      const behaviorMap: Record<string, SafetyEventRecord['behavior']> = {
        drowsy: 'Buồn ngủ',
        phone: 'Dùng điện thoại',
        yawning: 'Ngáp',
        distracted: 'Rời mắt khỏi đường',
        unbelted: 'Không cài dây an toàn',
      };
      const isDanger = nextScenario === 'drowsy' || nextScenario === 'phone';
      const newEv: SafetyEventRecord = {
        id: `EVT-2026-0${idNum}`,
        timestamp: timeStr,
        dateStr: '25/10/2026',
        behavior: behaviorMap[nextScenario] || 'Buồn ngủ',
        severity: isDanger ? 'DANGER' : 'WARN',
        source: 'Webcam Live',
        backend: activeBackend,
        ear: nextScenario === 'drowsy' ? 0.13 : 0.28,
        mar: nextScenario === 'yawning' ? 0.68 : 0.19,
        perclos: nextScenario === 'drowsy' ? 22.4 : 6.5,
        yaw: nextScenario === 'distracted' ? -34.0 : -3.2,
        pitch: nextScenario === 'drowsy' ? -18.0 : 1.8,
        roll: -0.5,
        durationSec: isDanger ? 1.8 : 1.5,
        occupantCount: 2,
        seatbeltStatus: nextScenario === 'unbelted' ? 'Ghế phụ: Chưa cài đai (!)' : 'Đã thắt (2/2)',
        metricsSummary:
          nextScenario === 'drowsy'
            ? 'EAR 0.13 (1.8s)'
            : nextScenario === 'phone'
            ? 'Phone Conf 0.92'
            : nextScenario === 'yawning'
            ? 'MAR 0.68 (Lần 3/5p)'
            : nextScenario === 'distracted'
            ? 'Yaw -34° (1.6s)'
            : 'Ghế phụ quên đai',
        scenarioType: nextScenario,
      };
      addSafetyEvent(newEv);
    }
  };

  const stopBrowserWebcam = () => {
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach((t) => t.stop());
      videoRef.current.srcObject = null;
    }
  };

  // Ask backend to release the physical webcam immediately (turns off camera LED)
  const releaseBackendCamera = async () => {
    try {
      await apiClient.stopCamera();
    } catch {
      // backend offline -> nothing to release
    }
  };

  const handleToggleCamera = () => {
    if (cameraState === 'running') {
      setCameraState('idle');
      stopBrowserWebcam();
      setUseRealWebcam(false);
      void releaseBackendCamera();
    } else {
      setCameraState('warmup');
      setTimeout(() => {
        setCameraState('running');
      }, 600);
    }
  };

  // Fallback: use the browser webcam directly (only when Python backend is not used).
  // Backend camera is released first so both don't fight over the same device.
  const handleRequestRealWebcam = async () => {
    if (useRealWebcam) {
      stopBrowserWebcam();
      setUseRealWebcam(false);
      return;
    }
    try {
      setUseRealWebcam(true);
      await releaseBackendCamera();
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraState('running');
    } catch {
      setUseRealWebcam(false);
      setCameraState('permission_denied');
    }
  };

  const handleTakeSnapshot = () => {
    const nowStr = new Date().toTimeString().slice(0, 8);
    setSnapshotToast(`Đã lưu Snapshot buồng lái lúc ${nowStr} (${activeBackend})`);
    setTimeout(() => setSnapshotToast(null), 3000);
  };

  return (
    <main className="flex-1 bg-[#0B0F19] flex flex-col">
      {/* Hidden video element for optional physical webcam stream */}
      <video ref={videoRef} className="hidden" playsInline muted />

      {/* Top Technical Control Bar (Linear / Automotive Cockpit Craft) */}
      <section
        aria-label="Thanh Điều Khiển Buồng Lái"
        className="bg-[#111827]/90 backdrop-blur-md border-b border-[#1F2937] px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 shadow-xs"
      >
        {/* Left Group: 1 Primary CTA + Camera Device Selector */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={handleToggleCamera}
            className={`h-9 px-4 rounded-lg font-semibold text-xs flex items-center gap-2 transition-all shadow-xs ${
              cameraState === 'running'
                ? 'bg-rose-500 hover:bg-rose-600 text-white'
                : 'bg-emerald-500 hover:bg-emerald-600 text-[#0B0F19] font-bold'
            }`}
          >
            {cameraState === 'running' ? (
              <>
                <CameraOff className="w-4 h-4" />
                <span>Dừng Giám Sát</span>
              </>
            ) : (
              <>
                <Camera className="w-4 h-4" />
                <span>Bắt Đầu Giám Sát</span>
              </>
            )}
          </button>

          <label htmlFor="camera-select" className="sr-only">
            Nguồn Camera
          </label>
          <select
            id="camera-select"
            value={cameraDevice}
            onChange={(e) => setCameraDevice(e.target.value)}
            className="h-9 px-3 rounded-lg bg-[#0B0F19] border border-[#334155] focus:border-[#06B6D4] text-xs font-mono text-[#F9FAFB] outline-none"
          >
            <option value="USB IR Cabin Cam #0">CAM #0 (1280x720 IR)</option>
            <option value="USB FHD Webcam #1">CAM #1 (RGB 1080p)</option>
            <option value="CSI Fisheye Cabin #2">CAM #2 (Wide 160°)</option>
          </select>

          <Link
            href="/calibration"
            className="h-9 px-3 rounded-lg bg-[#1E293B] hover:bg-[#334155] text-[#F9FAFB] border border-[#334155] text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Sliders className="w-3.5 h-3.5 text-[#06B6D4]" />
            <span>Hiệu Chuẩn</span>
          </Link>

          <Link
            href="/settings"
            title="Cấu hình ngưỡng cảnh báo"
            className="h-9 w-9 rounded-lg bg-[#1E293B] hover:bg-[#334155] text-[#9CA3AF] hover:text-[#F9FAFB] border border-[#334155] flex items-center justify-center transition-colors"
          >
            <Settings className="w-4 h-4" />
          </Link>
        </div>

        {/* Center Group: Edge AI Inference Engine Segmented Toggle (DEMO only: other engines are simulated) */}
        {DEMO_MODE && (
        <div
          role="group"
          aria-label="Chọn Backend suy luận"
          className="flex items-center p-1 rounded-lg bg-[#0B0F19] border border-[#1F2937]"
        >
          {(['PyTorch FP32', 'ONNX Runtime', 'TensorRT FP16'] as BackendEngine[]).map((engine) => {
            const active = activeBackend === engine;
            return (
              <button
                key={engine}
                type="button"
                onClick={() => handleSelectBackend(engine)}
                className={`h-7 px-3 rounded-md text-xs font-mono transition-all whitespace-nowrap ${
                  active
                    ? 'bg-[#1E293B] text-[#06B6D4] shadow-xs font-semibold'
                    : 'text-[#9CA3AF] hover:text-[#F9FAFB]'
                }`}
              >
                {engine}
              </button>
            );
          })}
        </div>
        )}

        {/* Right Group: Telemetry Pill & Canvas Overlays */}
        <div className="flex items-center gap-3">
          <div className="hidden xl:flex items-center gap-3 text-xs text-[#9CA3AF]">
            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={show50Face}
                onChange={(e) => {
                  setShow50Face(e.target.checked);
                  updateSettings({ ...settings, show50FaceLandmarks: e.target.checked });
                }}
                className="accent-[#06B6D4] rounded"
              />
              <span>50 Điểm Mặt</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={show17Oms}
                onChange={(e) => {
                  setShow17Oms(e.target.checked);
                  updateSettings({ ...settings, show17OmsKeypoints: e.target.checked });
                }}
                className="accent-[#06B6D4] rounded"
              />
              <span>17 Khớp OMS</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={show3DAxes}
                onChange={(e) => {
                  setShow3DAxes(e.target.checked);
                  updateSettings({ ...settings, show3DHeadAxes: e.target.checked });
                }}
                className="accent-[#06B6D4] rounded"
              />
              <span>Trục Góc Đầu</span>
            </label>
          </div>

          <div
            data-testid="live-fps-badge"
            className="px-3 py-1.5 rounded-lg bg-[#0B0F19] border border-[#1F2937] font-mono tabular-nums text-xs flex items-center gap-2 whitespace-nowrap"
          >
            <span className="text-emerald-400 font-bold">
              {cameraState === 'running'
                ? `${liveFps.toFixed(1)} FPS`
                : '-- FPS'}
            </span>
            <span className="text-[#334155]">/</span>
            <span className="text-[#F9FAFB]">
              {cameraState === 'running'
                ? `${liveTotalMs.toFixed(1)}ms`
                : '-- ms'}
            </span>
            {DEMO_MODE && (
              <>
                <span className="text-[#334155]">/</span>
                <span className="text-[#9CA3AF]">
                  GPU {cameraState === 'running' ? `${backendProfile.gpuUtil}%` : '0%'}
                </span>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Scenario Simulator Strip (Sleek Segmented Pills with Dot Status) */}
      <section
        aria-label="Kịch bản buồng lái"
        className="bg-[#0B0F19] border-b border-[#1F2937] px-4 lg:px-6 py-2 flex flex-wrap items-center justify-between gap-2"
      >
        {DEMO_MODE ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#9CA3AF] mr-1">
            Kịch bản mẫu:
          </span>
          {SCENARIO_PRESETS.map((preset) => {
            const active = scenario === preset.id && cameraState === 'running';
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  if (cameraState !== 'running') setCameraState('running');
                  handleSelectScenario(preset.id);
                }}
                title={preset.desc}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all flex items-center gap-1.5 ${
                  active
                    ? preset.id === 'drowsy' || preset.id === 'phone'
                      ? 'bg-rose-500/15 text-rose-400 ring-1 ring-rose-500/30'
                      : preset.id === 'normal'
                      ? 'bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/30'
                    : 'bg-[#111827] text-[#9CA3AF] hover:text-[#F9FAFB] hover:bg-[#1E293B]'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    active
                      ? preset.id === 'drowsy' || preset.id === 'phone'
                        ? 'bg-rose-500 animate-pulse'
                        : preset.id === 'normal'
                        ? 'bg-emerald-500'
                        : 'bg-amber-500'
                      : 'bg-[#475569]'
                  }`}
                />
                <span>{preset.label}</span>
              </button>
            );
          })}
        </div>
        ) : (
          <span className="text-[11px] font-mono text-[#9CA3AF]">
            Nguồn: {useRealWebcam ? 'Webcam trình duyệt' : 'Camera máy chủ AI'}
          </span>
        )}

        <div className="flex items-center gap-2">
          {/* AI Backend WebSocket Status */}
          <div
            className={`px-2.5 py-1 rounded-md text-[11px] font-mono flex items-center gap-1.5 whitespace-nowrap ${
              wsConnected
                ? 'bg-emerald-500/10 text-emerald-400 ring-1 ring-emerald-500/20'
                : 'bg-[#111827] text-[#9CA3AF]'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${wsConnected ? 'bg-emerald-400 animate-pulse' : 'bg-[#64748B]'}`} />
            <span>{wsConnected ? 'Backend Live 30Hz' : DEMO_MODE ? 'Mô phỏng' : 'Chưa kết nối'}</span>
          </div>

          <button
            type="button"
            onClick={() => setMirrorMode((v) => !v)}
            className={`px-2.5 py-1 rounded-md text-[11px] font-mono border whitespace-nowrap transition-colors ${
              mirrorMode
                ? 'bg-[#06B6D4]/15 border-[#06B6D4]/40 text-[#06B6D4]'
                : 'bg-[#111827] border-[#1F2937] text-[#9CA3AF] hover:text-[#F9FAFB]'
            }`}
            title="Lật gương camera như nhìn vào gương chiếu hậu"
          >
            {mirrorMode ? 'Lật gương: Bật' : 'Lật gương: Tắt'}
          </button>

          <button
            type="button"
            onClick={handleRequestRealWebcam}
            className="px-2.5 py-1 rounded-md bg-[#1E293B] hover:bg-[#334155] text-[11px] font-mono text-[#06B6D4] border border-[#06B6D4]/30 whitespace-nowrap"
          >
            {useRealWebcam ? 'Tắt Webcam' : 'Webcam trình duyệt'}
          </button>
        </div>
      </section>

      {/* Main Content Split: 65% Left (Video & HUD) - 35% Right (Telemetry Gauges, OMS Seat Map, Live Event Log) */}
      <div className="max-w-[1440px] w-full mx-auto px-4 lg:px-6 py-4 grid grid-cols-1 lg:grid-cols-12 gap-5 flex-1">
        {/* Left Main Area (8/12 ~ 66%) */}
        <div className="lg:col-span-8 flex flex-col space-y-3">
          {/* Dynamic Alert Banner (44px height) */}
          <div
            data-testid="dynamic-alert-banner"
            className={`min-h-[44px] px-4 py-2 rounded-[8px] border flex items-center justify-between gap-3 transition-colors ${
              cameraState !== 'running'
                ? 'bg-[#111827] border-[#1F2937] text-[#9CA3AF]'
                : alertEvaluation.severity === 'DANGER'
                ? 'bg-[#EF4444] border-[#EF4444] text-[#F9FAFB] animate-pulse'
                : alertEvaluation.severity === 'WARN'
                ? 'bg-[#F59E0B]/20 border-[#F59E0B] text-[#F59E0B]'
                : 'bg-[#10B981]/15 border-[#10B981]/50 text-[#10B981]'
            }`}
          >
            <div className="flex items-center gap-2.5 font-semibold text-xs sm:text-sm">
              {cameraState !== 'running' ? (
                <CameraOff className="w-4 h-4 shrink-0" />
              ) : alertEvaluation.severity === 'DANGER' ? (
                <Siren className="w-5 h-5 shrink-0" />
              ) : alertEvaluation.severity === 'WARN' ? (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              ) : (
                <ShieldCheck className="w-4 h-4 shrink-0" />
              )}
              <span>
                {cameraState === 'idle'
                  ? 'TRẠNG THÁI CHỜ: Camera đang tạm dừng'
                  : cameraState === 'warmup'
                  ? DEMO_MODE
                    ? `Đang nạp trọng số ${activeBackend} & cấp phát CUDA buffer...`
                    : 'Đang kết nối máy chủ AI...'
                  : cameraState === 'permission_denied'
                  ? 'CẢNH BÁO: Trình duyệt đã chặn quyền truy cập Webcam'
                  : alertEvaluation.message}
              </span>
            </div>

            <div className="hidden sm:flex items-center gap-2 text-xs font-mono shrink-0">
              <span>Ngưỡng EAR: {settings.earThreshold.toFixed(2)}</span>
            </div>
          </div>

          {/* 16:9 Video & Canvas Viewport with all 7 UI States */}
          <div className="relative">
            {cameraState === 'idle' ? (
              <div className="aspect-video w-full bg-[#111827] rounded-[8px] border-2 border-[#1F2937] flex flex-col items-center justify-center p-6 text-center space-y-4">
                <div className="w-14 h-14 rounded-full bg-[#1E293B] border border-[#334155] flex items-center justify-center text-[#9CA3AF]">
                  <Camera className="w-7 h-7" />
                </div>
                <div className="space-y-1 max-w-md">
                  <p className="text-base font-semibold text-[#F9FAFB]">
                    Nhấn [Bật Camera] để bắt đầu giám sát khoang lái thời gian thực
                  </p>
                  <p className="text-xs text-[#9CA3AF]">
                    Hệ thống sẽ kích hoạt luồng {cameraDevice} với engine {activeBackend}.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleToggleCamera}
                  className="h-9 px-4 rounded-[6px] bg-[#10B981] hover:bg-[#10B981]/90 text-[#0B0F19] font-semibold text-xs flex items-center gap-2"
                >
                  <Camera className="w-4 h-4" />
                  <span>Bật Camera Ngay</span>
                </button>
              </div>
            ) : cameraState === 'warmup' ? (
              <div className="aspect-video w-full bg-[#111827] rounded-[8px] border-2 border-[#06B6D4] flex flex-col items-center justify-center p-6 text-center space-y-4">
                <Loader2 className="w-9 h-9 text-[#06B6D4] animate-spin" />
                <div className="space-y-2 max-w-md">
                  <p className="text-sm font-semibold text-[#F9FAFB]">
                    {DEMO_MODE ? `Đang nạp trọng số ${activeBackend} & cấp phát CUDA buffer...` : 'Đang kết nối máy chủ AI...'}
                  </p>
                  <div className="w-64 h-2 bg-[#1E293B] rounded-full overflow-hidden mx-auto">
                    <div className="h-full bg-[#06B6D4] w-4/5 animate-pulse" />
                  </div>
                </div>
              </div>
            ) : cameraState === 'permission_denied' ? (
              <div className="aspect-video w-full bg-[#111827] rounded-[8px] border-2 border-[#F59E0B] flex flex-col items-center justify-center p-6 text-center space-y-4">
                <div className="w-12 h-12 rounded-full bg-[#F59E0B]/15 border border-[#F59E0B] flex items-center justify-center text-[#F59E0B]">
                  <Lock className="w-6 h-6" />
                </div>
                <div className="space-y-1.5 max-w-lg">
                  <p className="text-base font-semibold text-[#F9FAFB]">
                    Trình duyệt đã chặn quyền truy cập Webcam
                  </p>
                  <p className="text-xs text-[#9CA3AF]">
                    Vui lòng bấm vào biểu tượng ổ khóa trên thanh địa chỉ URL → Cho phép Camera → Tải lại{DEMO_MODE ? ', hoặc chuyển sang chế độ Video mẫu có sẵn' : ''}.
                  </p>
                </div>
                {DEMO_MODE && (
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <Link
                    href="/upload"
                    className="h-9 px-4 rounded-[6px] bg-[#06B6D4] text-[#0B0F19] font-semibold text-xs flex items-center gap-1.5"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Chuyển sang Kiểm Thử Video Có Sẵn (/upload)</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => setCameraState('running')}
                    className="h-9 px-4 rounded-[6px] bg-[#1E293B] text-[#F9FAFB] border border-[#334155] text-xs font-medium"
                  >
                    Chạy Luồng Mô Phỏng IR Buồng Lái
                  </button>
                </div>
                )}
              </div>
            ) : !DEMO_MODE && !hasLiveTelemetry && !useRealWebcam ? (
              <div className="aspect-video w-full bg-[#111827] rounded-[8px] border-2 border-[#1F2937] flex flex-col items-center justify-center p-6 text-center space-y-3">
                <Loader2 className="w-8 h-8 text-[#06B6D4] animate-spin" />
                <p className="text-sm font-semibold text-[#F9FAFB]">
                  {wsConnected ? 'Đang chờ hình ảnh từ máy chủ AI...' : 'Đang kết nối máy chủ AI...'}
                </p>
                <p className="text-xs text-[#9CA3AF]">Chưa có dữ liệu thật thì hệ thống chưa giám sát tài xế.</p>
              </div>
            ) : (
              <div className="relative">
                <CabinHudCanvas
                  scenario={scenario}
                  severity={alertEvaluation.severity}
                  ear={currentMetrics.ear}
                  mar={currentMetrics.mar}
                  perclos={currentMetrics.perclos}
                  yaw={currentMetrics.yaw}
                  pitch={currentMetrics.pitch}
                  roll={currentMetrics.roll}
                  fps={liveFps}
                  detMs={hasLiveTelemetry ? liveTelemetry?.perf?.detMs ?? 0 : DEMO_MODE ? backendProfile.detMs : 0}
                  kptMs={hasLiveTelemetry ? liveTelemetry?.perf?.kptMs ?? 0 : DEMO_MODE ? backendProfile.kptMs : 0}
                  stgcnMs={hasLiveTelemetry ? liveTelemetry?.perf?.stgcnMs ?? 0 : DEMO_MODE ? backendProfile.stgcnMs : 0}
                  show50FaceLandmarks={show50Face}
                  show17OmsKeypoints={show17Oms}
                  show3DHeadAxes={show3DAxes}
                  cameraLabel={`CAM_01 | ${liveTelemetry?.frameSize ? `${liveTelemetry.frameSize.width}x${liveTelemetry.frameSize.height}` : '1280x720'} | ${wsConnected ? (useRealWebcam ? 'Webcam Live (Edge AI 50 Kpts)' : 'Backend AI Live') : useRealWebcam ? 'Webcam trình duyệt' : 'Mô phỏng'}`}
                  videoRef={useRealWebcam ? videoRef : undefined}
                  frameImageRef={wsConnected && !useRealWebcam ? frameImgRef : undefined}
                  realLandmarks50={liveTelemetry?.dms?.landmarks50}
                  realDriverBbox={liveTelemetry?.dms?.driverBbox ?? undefined}
                  realPersons17Kpts={liveTelemetry?.oms?.persons17kpts}
                  realPhonesBbox={liveTelemetry?.oms?.phonesBbox}
                  mirrorMode={mirrorMode}
                />

                {/* Bottom-Right HUD Corner Action Buttons (Snapshot & Audio Toggle) */}
                <div className="absolute bottom-3 right-3 flex items-center gap-2">
                  {DEMO_MODE && (
                  <button
                    type="button"
                    onClick={handleTakeSnapshot}
                    className="h-8 px-2.5 rounded-[4px] bg-[#0B0F19]/90 hover:bg-[#1E293B] text-[#F9FAFB] border border-[#1F2937] text-xs font-mono flex items-center gap-1.5 transition-colors"
                  >
                    <Aperture className="w-3.5 h-3.5 text-[#06B6D4]" />
                    <span>Snapshot</span>
                  </button>
                  )}
                  <button
                    type="button"
                    aria-label={audioEnabled ? 'Tắt loa cảnh báo' : 'Bật loa cảnh báo'}
                    onClick={() => setAudioEnabled((v) => !v)}
                    className={`h-8 px-2.5 rounded-[4px] border text-xs font-mono flex items-center gap-1.5 transition-colors ${
                      audioEnabled
                        ? 'bg-[#0B0F19]/90 border-[#10B981]/50 text-[#10B981]'
                        : 'bg-[#0B0F19]/90 border-[#1F2937] text-[#64748B]'
                    }`}
                  >
                    {audioEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                    <span>{audioEnabled ? 'Loa: Bật' : 'Loa: Tắt'}</span>
                  </button>
                </div>
              </div>
            )}

            {snapshotToast && (
              <div className="mt-2 px-3 py-2 rounded bg-[#1E293B] border border-[#06B6D4] text-xs font-mono text-[#06B6D4] flex items-center justify-between">
                <span>{snapshotToast}</span>
              </div>
            )}
          </div>

          {/* Mobile Layer Toggles & Quick Links */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#111827] border border-[#1F2937] rounded-[8px] px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-4 text-[#9CA3AF]">
              <span className="font-semibold text-[#F9FAFB]">Lớp phủ Canvas:</span>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={show50Face}
                  onChange={(e) => setShow50Face(e.target.checked)}
                  className="accent-[#06B6D4]"
                />
                <span>50 Điểm Mặt (EAR/MAR)</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={show17Oms}
                  onChange={(e) => setShow17Oms(e.target.checked)}
                  className="accent-[#06B6D4]"
                />
                <span>17 Khớp Xương COCO</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={show3DAxes}
                  onChange={(e) => setShow3DAxes(e.target.checked)}
                  className="accent-[#06B6D4]"
                />
                <span>Trục Góc Đầu 3D</span>
              </label>
            </div>

            {DEMO_MODE && (
              <Link href="/upload" className="text-[#06B6D4] hover:underline font-mono">
                Chuyển sang Video mẫu (/upload) →
              </Link>
            )}
          </div>
        </div>

        {/* Right Column (4/12 ~ 34%): 3 Stacked Cockpit Blocks */}
        <div className="lg:col-span-4 flex flex-col space-y-4">
          {/* Block 1: 2x2 Biometric Telemetry Gauges (Surface Layer 1: Clean 1px border, shadow-xs) */}
          <div className="grid grid-cols-2 gap-3">
            {/* Gauge 1: EAR (Eye Aspect Ratio) */}
            <div className="bg-[#111827] border border-[#1F2937] rounded-xl p-4 flex flex-col justify-between space-y-2 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#9CA3AF]">Chỉ số Mắt (EAR)</span>
                <span className="text-[11px] font-mono text-[#64748B]">
                  Ngưỡng: {settings.earThreshold.toFixed(2)}
                </span>
              </div>

              <div className="font-mono tabular-nums">
                {cameraState !== 'running' ? (
                  <span className="text-2xl font-bold text-[#64748B]">--</span>
                ) : !currentMetrics.faceDetected ? (
                  <span className="text-xs font-bold text-amber-400">N/A (Bị che)</span>
                ) : (
                  <span
                    className={`text-[26px] leading-[32px] font-bold ${
                      currentMetrics.ear < settings.earThreshold ? 'text-rose-400' : 'text-emerald-400'
                    }`}
                  >
                    {currentMetrics.ear.toFixed(2)}
                  </span>
                )}
              </div>

              {/* 10s Sparkline + Threshold Cut Line (Recessed Layer 2) */}
              <div className="relative h-8 w-full bg-[#0B0F19] rounded-md px-1.5 py-1 flex items-end gap-1">
                {/* Horizontal threshold dashed line */}
                <div
                  className="absolute left-0 right-0 border-t border-dashed border-rose-500/60"
                  style={{ bottom: `${Math.min(90, (settings.earThreshold / 0.4) * 100)}%` }}
                />
                {earHistory.map((val, i) => {
                  const pct = Math.min(100, Math.max(12, (val / 0.4) * 100));
                  const isLow = val < settings.earThreshold;
                  return (
                    <div
                      key={i}
                      style={{ height: `${pct}%` }}
                      className={`flex-1 rounded-t-[2px] ${
                        isLow ? 'bg-rose-500' : 'bg-emerald-500'
                      }`}
                    />
                  );
                })}
              </div>
            </div>

            {/* Gauge 2: PERCLOS (60s Rolling Window) */}
            <div className="bg-[#111827] border border-[#1F2937] rounded-xl p-4 flex flex-col justify-between space-y-2 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#9CA3AF]">PERCLOS 60s</span>
                <span className="text-[11px] font-mono text-[#64748B]">
                  Ngưỡng: {settings.perclosThreshold.toFixed(0)}%
                </span>
              </div>

              <div className="flex items-baseline justify-between font-mono tabular-nums">
                {cameraState !== 'running' ? (
                  <span className="text-2xl font-bold text-[#64748B]">--</span>
                ) : (
                  <span
                    className={`text-[26px] leading-[32px] font-bold ${
                      currentMetrics.perclos > settings.perclosThreshold
                        ? 'text-rose-400'
                        : 'text-emerald-400'
                    }`}
                  >
                    {currentMetrics.perclos.toFixed(1)}%
                  </span>
                )}
              </div>

              {/* Progress Bar (Recessed Layer 2) */}
              <div className="space-y-1">
                <div className="w-full h-2.5 bg-[#0B0F19] rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      currentMetrics.perclos > settings.perclosThreshold
                        ? 'bg-rose-500'
                        : 'bg-emerald-500'
                    }`}
                    style={{
                      width:
                        cameraState === 'running'
                          ? `${Math.min(100, (currentMetrics.perclos / 30) * 100)}%`
                          : '0%',
                    }}
                  />
                </div>
                <div className="text-[11px] font-mono text-[#9CA3AF]">
                  {currentMetrics.perclos > settings.perclosThreshold
                    ? 'Nguy cơ vi giấc ngủ'
                    : 'Tỉnh táo ổn định'}
                </div>
              </div>
            </div>

            {/* Gauge 3: MAR (Mouth Aspect Ratio) */}
            <div className="bg-[#111827] border border-[#1F2937] rounded-xl p-4 flex flex-col justify-between space-y-2 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#9CA3AF]">Mở Miệng (MAR)</span>
                <span className="text-[11px] font-mono text-[#64748B]">
                  Ngưỡng: {settings.marThreshold.toFixed(2)}
                </span>
              </div>

              <div className="font-mono tabular-nums">
                {cameraState !== 'running' ? (
                  <span className="text-2xl font-bold text-[#64748B]">--</span>
                ) : !currentMetrics.faceDetected ? (
                  <span className="text-xs font-bold text-amber-400">N/A (Bị che)</span>
                ) : (
                  <span
                    className={`text-[26px] leading-[32px] font-bold ${
                      currentMetrics.mar > settings.marThreshold ? 'text-amber-400' : 'text-[#F9FAFB]'
                    }`}
                  >
                    {currentMetrics.mar.toFixed(2)}
                  </span>
                )}
              </div>

              <div className="text-[11px] font-mono text-[#9CA3AF] flex items-center justify-between pt-1 border-t border-[#1F2937]">
                <span>Ngáp (5 phút):</span>
                <span className={yawnsLast5Min > 0 ? 'text-amber-400 font-semibold' : 'text-[#F9FAFB]'}>
                  {yawnsLast5Min} lần
                </span>
              </div>
            </div>

            {/* Gauge 4: Head Pose 3D (Yaw / Pitch / Roll) */}
            <div className="bg-[#111827] border border-[#1F2937] rounded-xl p-4 flex flex-col justify-between space-y-2 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#9CA3AF]">Góc Đầu 3D</span>
                <span className="text-[11px] font-mono text-[#06B6D4]">Euler</span>
              </div>

              <div className="grid grid-cols-3 gap-1 font-mono tabular-nums text-xs pt-0.5">
                <div className="bg-[#0B0F19] p-1.5 rounded text-center">
                  <div className="text-[10px] text-rose-400">YAW</div>
                  <div className="font-bold text-[#F9FAFB]">
                    {cameraState === 'running'
                      ? `${currentMetrics.yaw > 0 ? '+' : ''}${currentMetrics.yaw.toFixed(1)}°`
                      : '--'}
                  </div>
                </div>
                <div className="bg-[#0B0F19] p-1.5 rounded text-center">
                  <div className="text-[10px] text-emerald-400">PITCH</div>
                  <div className="font-bold text-[#F9FAFB]">
                    {cameraState === 'running'
                      ? `${currentMetrics.pitch > 0 ? '+' : ''}${currentMetrics.pitch.toFixed(1)}°`
                      : '--'}
                  </div>
                </div>
                <div className="bg-[#0B0F19] p-1.5 rounded text-center">
                  <div className="text-[10px] text-[#06B6D4]">ROLL</div>
                  <div className="font-bold text-[#F9FAFB]">
                    {cameraState === 'running'
                      ? `${currentMetrics.roll > 0 ? '+' : ''}${currentMetrics.roll.toFixed(1)}°`
                      : '--'}
                  </div>
                </div>
              </div>

              <div className="text-[11px] font-mono text-[#9CA3AF] truncate">
                Hướng: <span className="text-[#F9FAFB]">{currentMetrics.gazeLabel}</span>
              </div>
            </div>
          </div>

          {/* Block 2: OMS Cabin Occupancy & 2D Top-Down 5-Seat Map (Layer 1 Surface) */}
          <div className="bg-[#111827] border border-[#1F2937] rounded-xl p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#9CA3AF]">
                Giám Sát Khoang Lái (OMS)
              </h2>
              <span className="text-xs font-mono tabular-nums text-[#06B6D4] font-semibold">
                {DEMO_MODE
                  ? 'Có mặt: 2/5 ghế'
                  : `Phát hiện: ${hasLiveTelemetry ? liveTelemetry?.oms?.totalOccupants ?? 0 : '--'} người`}
              </span>
            </div>

            {!DEMO_MODE ? (
              <div className="bg-[#0B0F19] rounded-xl p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[#9CA3AF]">Dây an toàn</span>
                  <span className="font-mono text-[#64748B]">Chưa hỗ trợ</span>
                </div>
                <p className="text-[11px] text-[#64748B]">
                  Cần cảm biến khóa đai của xe (CAN/OBD) hoặc mô hình nhận diện đai riêng.
                </p>
              </div>
            ) : (
            /* 5-Seat Top-Down Car Layout (Recessed Layer 2) */
            <div className="bg-[#0B0F19] rounded-xl p-3 space-y-2.5">
              {/* Front Row (Driver + Front Passenger) */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="p-2.5 rounded-lg bg-[#111827] border border-emerald-500/30 flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-[#F9FAFB]">Ghế lái (#1)</div>
                    <div className="text-[11px] font-mono text-emerald-400">Đã thắt dây đai</div>
                  </div>
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                </div>

                <div
                  className={`p-2.5 rounded-lg bg-[#111827] border flex items-center justify-between ${
                    currentMetrics.passengerSeatbeltOk
                      ? 'border-emerald-500/30'
                      : 'border-amber-500/50'
                  }`}
                >
                  <div>
                    <div className="text-xs font-semibold text-[#F9FAFB]">Ghế phụ (#2)</div>
                    <div
                      className={`text-[11px] font-mono ${
                        currentMetrics.passengerSeatbeltOk ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {currentMetrics.passengerSeatbeltOk
                        ? 'Đã thắt dây đai'
                        : 'Chưa cài đai (!)'}
                    </div>
                  </div>
                  <span
                    className={`w-2 h-2 rounded-full ${
                      currentMetrics.passengerSeatbeltOk ? 'bg-emerald-400' : 'bg-amber-400'
                    }`}
                  />
                </div>
              </div>

              {/* Rear Row (3 Empty Seats) */}
              <div className="grid grid-cols-3 gap-2">
                {['Sau Trái', 'Sau Giữa', 'Sau Phải'].map((seatName) => (
                  <div
                    key={seatName}
                    className="p-2 rounded-md bg-[#111827]/40 text-center"
                  >
                    <div className="text-[11px] text-[#9CA3AF]">{seatName}</div>
                    <div className="text-[10px] font-mono text-[#64748B]">Trống</div>
                  </div>
                ))}
              </div>
            </div>
            )}

            {/* ST-GCN Behavior Status Line */}
            <div className="flex items-center justify-between text-xs font-mono pt-1 border-t border-[#1F2937]">
              <span>
                Vô-lăng:{' '}
                {DEMO_MODE ? (
                  <strong className={currentMetrics.handsOnWheel ? 'text-emerald-400' : 'text-rose-400'}>
                    {currentMetrics.handsOnWheel ? 'Hai tay' : 'Rời 1 tay'}
                  </strong>
                ) : (
                  <strong className="text-[#64748B]">Chưa hỗ trợ</strong>
                )}
              </span>
              <span>
                Điện thoại:{' '}
                <strong className={currentMetrics.phoneDetected ? 'text-rose-400' : 'text-emerald-400'}>
                  {currentMetrics.phoneDetected ? 'CẢNH BÁO' : 'Bình thường'}
                </strong>
              </span>
            </div>
          </div>

          {/* Block 3: Live Event Stream Table (Layer 1 Surface) */}
          <div className="bg-[#111827] border border-[#1F2937] rounded-xl p-4 flex flex-col space-y-2.5 shadow-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#9CA3AF]">
                Sự Kiện Trực Tiếp
              </h2>
              <Link href="/events" className="text-xs font-mono text-[#06B6D4] hover:underline">
                Xem tất cả ({events.length}) →
              </Link>
            </div>

            <div className="h-[210px] overflow-y-auto rounded-lg bg-[#0B0F19]">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-[#111827] text-[#9CA3AF] font-mono text-[11px] border-b border-[#1F2937]">
                  <tr>
                    <th className="py-2 px-2.5">Thời gian</th>
                    <th className="py-2 px-2">Vi phạm</th>
                    <th className="py-2 px-2">Mức độ</th>
                    <th className="py-2 px-2 text-right">Chi tiết</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1F2937]/70 font-mono tabular-nums">
                  {events.slice(0, 10).map((ev) => (
                    <tr
                      key={ev.id}
                      className="group hover:bg-[#1E293B]/40 transition-colors"
                    >
                      <td className="py-2 px-2.5 text-[#9CA3AF] whitespace-nowrap">
                        {ev.timestamp}
                      </td>
                      <td className="py-2 px-2 font-sans font-medium text-[#F9FAFB]">
                        <Link href={`/events/${ev.id}`} className="hover:text-[#06B6D4]">
                          {ev.behavior}
                        </Link>
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-[11px] font-medium ${
                            ev.severity === 'DANGER'
                              ? 'bg-rose-500/10 text-rose-400 ring-1 ring-inset ring-rose-500/20'
                              : 'bg-amber-500/10 text-amber-400 ring-1 ring-inset ring-amber-500/20'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              ev.severity === 'DANGER' ? 'bg-rose-500 animate-pulse' : 'bg-amber-500'
                            }`}
                          />
                          {ev.severity === 'DANGER' ? 'Nguy hiểm' : 'Cảnh báo'}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setSelectedSnapshotEvent(ev)}
                          aria-label={`Xem nhanh ảnh sự kiện ${ev.id}`}
                          className="text-[#06B6D4] hover:underline inline-flex items-center gap-1 opacity-80 group-hover:opacity-100 transition-opacity"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Xem</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* Quick Snapshot Modal when clicking [Xem] in Live Event Stream */}
      {selectedSnapshotEvent && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="snapshot-modal-title"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="bg-[#1E293B] border border-[#334155] rounded-[8px] max-w-2xl w-full p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-[#334155] pb-3">
              <div>
                <h3 id="snapshot-modal-title" className="text-base font-bold text-[#F9FAFB]">
                  Ảnh Chụp Vi Phạm #{selectedSnapshotEvent.id} — {selectedSnapshotEvent.behavior}
                </h3>
                <p className="text-xs font-mono text-[#9CA3AF]">
                  Thời điểm: {selectedSnapshotEvent.dateStr} {selectedSnapshotEvent.timestamp} |{' '}
                  {selectedSnapshotEvent.metricsSummary}
                </p>
              </div>
              <button
                type="button"
                aria-label="Đóng cửa sổ xem ảnh"
                onClick={() => setSelectedSnapshotEvent(null)}
                className="p-1.5 rounded bg-[#111827] text-[#9CA3AF] hover:text-[#F9FAFB]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {selectedSnapshotEvent.snapshotUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL from the AI server
              <img
                src={`${BACKEND_BASE}${selectedSnapshotEvent.snapshotUrl}`}
                alt={`Ảnh chụp sự kiện ${selectedSnapshotEvent.id}`}
                className="w-full rounded-md border border-[#334155]"
              />
            ) : !DEMO_MODE ? (
              <div className="aspect-video w-full rounded-md bg-[#111827] border border-[#334155] flex items-center justify-center text-xs text-[#9CA3AF]">
                Sự kiện này không có ảnh chụp
              </div>
            ) : (
            <CabinHudCanvas
              scenario={selectedSnapshotEvent.scenarioType}
              severity={selectedSnapshotEvent.severity}
              ear={selectedSnapshotEvent.ear}
              mar={selectedSnapshotEvent.mar}
              perclos={selectedSnapshotEvent.perclos}
              yaw={selectedSnapshotEvent.yaw}
              pitch={selectedSnapshotEvent.pitch}
              roll={selectedSnapshotEvent.roll}
              fps={58.4}
              detMs={4.2}
              kptMs={6.8}
              stgcnMs={3.1}
              compactMode={true}
            />
            )}

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => setSelectedSnapshotEvent(null)}
                className="h-9 px-4 rounded-[6px] bg-[#111827] text-[#F9FAFB] text-xs font-medium"
              >
                Đóng
              </button>
              <Link
                href={`/events/${selectedSnapshotEvent.id}`}
                className="h-9 px-4 rounded-[6px] bg-[#06B6D4] text-[#0B0F19] font-semibold text-xs flex items-center gap-1.5"
              >
                <span>Mở Phân Tích Pháp Y Chi Tiết (/events/{selectedSnapshotEvent.id}) →</span>
              </Link>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
