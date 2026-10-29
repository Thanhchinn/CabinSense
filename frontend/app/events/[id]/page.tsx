'use client';

import React, { useState, useEffect, use } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Download,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  AlertTriangle,
  Activity,
} from 'lucide-react';
import { useCabinGuard } from '@/lib/cabinguard-context';
import { apiClient, BACKEND_BASE } from '@/lib/api-client';
import { DEMO_MODE } from '@/lib/demo-mode';
import { mapBackendEvent } from '@/lib/event-mapping';
import CabinHudCanvas from '@/components/CabinHudCanvas';
import type { SafetyEventRecord } from '@/lib/cabinguard-logic';

// Generate 10-second (100 sample points = 300 frames at 30fps) forensic time-series
const TIME_SERIES_POINTS = Array.from({ length: 101 }, (_, idx) => {
  const sec = Number((idx * 0.1).toFixed(1));
  const frame = idx * 3;
  // Microsleep dip between 3.8s and 6.2s (EAR drops below 0.22 down to 0.11 at 5.0s)
  const isDip = sec >= 3.8 && sec <= 6.2;
  const distFromCenter = Math.abs(sec - 5.0);
  const ear = isDip
    ? Number((0.11 + (distFromCenter / 1.2) * 0.09).toFixed(2))
    : Number((0.30 + Math.sin(idx * 0.4) * 0.015).toFixed(2));
  const mar = Number((0.18 + Math.cos(idx * 0.25) * 0.02).toFixed(2));
  const pitch = isDip
    ? Number((-19.4 + (distFromCenter / 1.2) * 8).toFixed(1))
    : Number((-2.5 + Math.sin(idx * 0.3) * 1.5).toFixed(1));
  const yaw = Number((-4.0 + Math.cos(idx * 0.2) * 1.8).toFixed(1));
  return { sec, frame, ear, mar, pitch, yaw };
});

export default function EventDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const resolvedParams = use(params);
  const rawId = decodeURIComponent(resolvedParams.id).replace(/^#/, '');
  const { events } = useCabinGuard();

  const [remoteEvent, setRemoteEvent] = useState<SafetyEventRecord | null>(null);

  const matchedEvent =
    events.find((e) => e.id.toLowerCase() === rawId.toLowerCase()) ||
    (rawId === 'EVT-0892' ? events[0] : null);

  useEffect(() => {
    if (!matchedEvent) {
      const numId = Number(rawId.replace(/\D/g, ''));
      if (numId > 0) {
        apiClient
          .getEventById(numId)
          .then((be) => {
            const mapped = mapBackendEvent(be);
            setRemoteEvent(mapped);
          })
          .catch(() => {});
      }
    }
  }, [matchedEvent, rawId]);

  const activeEvent = matchedEvent || remoteEvent;

  // Default to index 50 (5.0s, frame 150 where EAR is lowest = 0.11)
  const [selectedIdx, setSelectedIdx] = useState<number>(50);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<'clip' | 'snapshot'>('clip');
  const [show50Face, setShow50Face] = useState<boolean>(true);
  const [show17Oms, setShow17Oms] = useState<boolean>(true);
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isPlaying) return;
    const timer = setInterval(() => {
      setSelectedIdx((prev) => (prev >= 100 ? 0 : prev + 1));
    }, 100);
    return () => clearInterval(timer);
  }, [isPlaying]);

  // Support Left/Right keyboard arrows for frame-by-frame stepping
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        setSelectedIdx((p) => Math.max(0, p - 1));
      } else if (e.key === 'ArrowRight') {
        setSelectedIdx((p) => Math.min(100, p + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!activeEvent) {
    return (
      <main className="flex-1 bg-background text-foreground py-16 px-4 flex flex-col items-center justify-center text-center space-y-4">
        <div className="w-14 h-14 rounded-full bg-warning-bg border border-warning/40 flex items-center justify-center text-amber-400">
          <AlertTriangle className="w-8 h-8" />
        </div>
        <div className="space-y-1">
          <h1 className="text-xl font-bold text-foreground">
            Mã sự kiện không tồn tại hoặc đã bị xóa
          </h1>
          <p className="text-sm text-muted-foreground">
            Không tìm thấy hồ sơ pháp y cho mã sự kiện #{rawId}.
          </p>
        </div>
        <Link
          href="/events"
          className="h-9 px-4 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground font-semibold text-xs inline-flex items-center gap-1.5 transition-colors shadow-xs"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Quay về Nhật Ký Sự Kiện (/events)</span>
        </Link>
      </main>
    );
  }

  const currentPoint = TIME_SERIES_POINTS[selectedIdx] || TIME_SERIES_POINTS[50];

  const handleDownloadEvidence = () => {
    const payload = {
      event: activeEvent,
      forensicTimeline300Frames: TIME_SERIES_POINTS,
      exportedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeEvent.id}_forensic_evidence.json`;
    a.click();
    URL.revokeObjectURL(url);
    setDownloadMsg(`Đã xuất gói bằng chứng ${activeEvent.id}_forensic_evidence.json`);
    setTimeout(() => setDownloadMsg(null), 3500);
  };

  return (
    <main className="flex-1 bg-background text-foreground py-6 px-4 sm:px-6 lg:px-8 selection:bg-primary/20 selection:text-primary">
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Top Breadcrumb & Event Header Bar */}
        <section className="bg-card border border-border rounded-xl p-4 flex flex-wrap items-center justify-between gap-4 shadow-xs">
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/events"
              className="h-9 px-3 rounded-lg bg-muted hover:bg-card text-muted-foreground hover:text-foreground border border-border text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-primary" />
              <span>Quay lại Nhật ký</span>
            </Link>

            <span className="font-mono text-base font-bold text-foreground">
              #{activeEvent.id}
            </span>

            <span
              className={`px-3 py-1 rounded-md text-xs font-mono font-bold border ${
                activeEvent.severity === 'DANGER'
                  ? 'bg-danger-bg text-rose-300 border-danger/40'
                  : 'bg-warning-bg text-amber-300 border-warning/40'
              }`}
            >
              {activeEvent.severity === 'DANGER'
                ? `NGUY HIỂM: ${activeEvent.behavior.toUpperCase()} (MICROSLEEP)`
                : `CHÚ Ý: ${activeEvent.behavior.toUpperCase()}`}
            </span>

            <span className="text-xs font-mono text-muted-foreground">
              Thời gian: {activeEvent.dateStr} {activeEvent.timestamp}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {downloadMsg && (
              <span className="text-xs font-mono text-emerald-400 bg-safe-bg px-2.5 py-1 rounded-md border border-safe/30">
                {downloadMsg}
              </span>
            )}
            <button
              type="button"
              onClick={handleDownloadEvidence}
              className="h-9 px-4 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground font-semibold text-xs flex items-center gap-2 transition-colors whitespace-nowrap shadow-xs"
            >
              <Download className="w-4 h-4" />
              <span>Tải Trọn Bộ Bằng Chứng (.JSON + .MP4)</span>
            </button>
          </div>
        </section>

        {/* Upper Half: 60% Left (5s Clip / Snapshot Viewer) - 40% Right (Forensic Metadata Card) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left 60% (7/12) */}
          <div className="lg:col-span-7 bg-card border border-border rounded-xl p-4 flex flex-col justify-between space-y-3 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-muted border border-border">
                <button
                  type="button"
                  onClick={() => setViewMode('clip')}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-all ${
                    viewMode === 'clip'
                      ? 'bg-card text-primary font-semibold shadow-xs border border-border/80'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Đoạn Clip 5s Quanh Sự Kiện
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('snapshot');
                    setIsPlaying(false);
                    setSelectedIdx(50);
                  }}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-all ${
                    viewMode === 'snapshot'
                      ? 'bg-card text-primary font-semibold shadow-xs border border-border/80'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Ảnh Snapshot Đỉnh Điểm (EAR {activeEvent.ear})
                </button>
              </div>

              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <label className="flex items-center gap-1.5 cursor-pointer hover:text-foreground transition-colors select-none">
                  <input
                    type="checkbox"
                    checked={show50Face}
                    onChange={(e) => setShow50Face(e.target.checked)}
                    className="accent-primary"
                  />
                  <span>50 Điểm Mặt</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer hover:text-foreground transition-colors select-none">
                  <input
                    type="checkbox"
                    checked={show17Oms}
                    onChange={(e) => setShow17Oms(e.target.checked)}
                    className="accent-primary"
                  />
                  <span>17 Điểm Xương</span>
                </label>
              </div>
            </div>

            {/* Real evidence recorded by the AI server */}
            {activeEvent.clipUrl && viewMode === 'clip' ? (
              <video
                key={activeEvent.clipUrl}
                src={`${BACKEND_BASE}${activeEvent.clipUrl}`}
                controls
                playsInline
                className="w-full aspect-video rounded-xl bg-black border border-border"
              />
            ) : activeEvent.snapshotUrl && (viewMode === 'snapshot' || !DEMO_MODE) ? (
              // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL from the AI server
              <img
                src={`${BACKEND_BASE}${activeEvent.snapshotUrl}`}
                alt={`Ảnh chụp sự kiện ${activeEvent.id}`}
                className="w-full aspect-video object-contain rounded-xl bg-black border border-border"
              />
            ) : !DEMO_MODE ? (
              <div className="w-full aspect-video rounded-xl bg-muted border border-border flex items-center justify-center text-center p-4 text-xs text-muted-foreground">
                {activeEvent.ongoing
                  ? 'Sự kiện đang diễn ra – clip bằng chứng sẽ có sau vài giây.'
                  : 'Sự kiện này không có ảnh hoặc clip bằng chứng.'}
              </div>
            ) : (
              <div className="rounded-xl border border-border overflow-hidden bg-muted">
                <CabinHudCanvas
                  scenario={currentPoint.ear < 0.22 ? 'drowsy' : activeEvent.scenarioType}
                  severity={currentPoint.ear < 0.22 ? 'DANGER' : 'SAFE'}
                  ear={currentPoint.ear}
                  mar={currentPoint.mar}
                  perclos={activeEvent.perclos}
                  yaw={currentPoint.yaw}
                  pitch={currentPoint.pitch}
                  roll={activeEvent.roll}
                  fps={58.4}
                  detMs={4.2}
                  kptMs={6.8}
                  stgcnMs={3.1}
                  show50FaceLandmarks={show50Face}
                  show17OmsKeypoints={show17Oms}
                  cameraLabel={`FORENSIC | Frame ${currentPoint.frame}/300 | t=${currentPoint.sec.toFixed(1)}s`}
                />
              </div>
            )}

            {/* Frame-by-frame Playback Controls (Surface Layer 2: Recessed Inset) */}
            <div className="bg-muted border border-border-subtle rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="Lùi 1 frame"
                  onClick={() => setSelectedIdx((p) => Math.max(0, p - 1))}
                  className="p-1.5 rounded-lg bg-card hover:bg-card/80 text-foreground border border-border transition-colors"
                >
                  <SkipBack className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsPlaying((v) => !v)}
                  className="h-8 px-3 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground font-semibold text-xs flex items-center gap-1.5 transition-colors shadow-xs"
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{isPlaying ? 'Tạm dừng' : 'Phát lại'}</span>
                </button>
                <button
                  type="button"
                  aria-label="Tiến 1 frame"
                  onClick={() => setSelectedIdx((p) => Math.min(100, p + 1))}
                  className="p-1.5 rounded-lg bg-card hover:bg-card/80 text-foreground border border-border transition-colors"
                >
                  <SkipForward className="w-4 h-4" />
                </button>
              </div>

              <div className="font-mono tabular-nums text-xs text-muted-foreground">
                Frame <strong className="text-foreground">{currentPoint.frame}</strong> / 300 (
                <strong className="text-primary">{currentPoint.sec.toFixed(1)}s</strong> / 10.0s) ·{' '}
                EAR: <strong className={currentPoint.ear < 0.22 ? 'text-rose-400' : 'text-emerald-400'}>{currentPoint.ear.toFixed(2)}</strong>
              </div>
            </div>
          </div>

          {/* Right 40% (5/12): Forensic Metadata Card */}
          <div className="lg:col-span-5 bg-card border border-border rounded-xl p-5 flex flex-col justify-between space-y-4 shadow-xs">
            <div className="space-y-4">
              <h2 className="text-base font-semibold uppercase tracking-wider text-foreground border-b border-border pb-2.5">
                Hồ Sơ Kỹ Thuật Lúc Vi Phạm (Forensic Metadata)
              </h2>

              <dl className="divide-y divide-border/60 text-xs font-mono tabular-nums">
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-muted-foreground">Thời điểm bắt đầu – kết thúc</dt>
                  <dd className="text-foreground">22:14:06.8 – 22:14:09.2</dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-muted-foreground">Thời lượng kéo dài</dt>
                  <dd className="text-rose-400 font-bold">
                    {activeEvent.durationSec.toFixed(1)}s (72 frames liên tiếp)
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-muted-foreground">EAR thấp nhất / Hiện tại</dt>
                  <dd className="text-rose-400 font-bold">
                    {activeEvent.ear.toFixed(2)} (Frame hiện tại: {currentPoint.ear.toFixed(2)})
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-muted-foreground">Chỉ số PERCLOS (Cửa sổ 60s)</dt>
                  <dd className="text-rose-400 font-bold">{activeEvent.perclos.toFixed(1)}% (&gt; 15%)</dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-muted-foreground">Góc đầu 3D (Yaw / Pitch / Roll)</dt>
                  <dd className="text-foreground">
                    Yaw {currentPoint.yaw}° | Pitch {currentPoint.pitch}° (Cúi gật)
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-muted-foreground">Trạng thái Khoang lái OMS</dt>
                  <dd className="text-emerald-400">
                    {activeEvent.occupantCount} người · {activeEvent.seatbeltStatus}
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-muted-foreground">Backend Suy Luận &amp; Độ trễ</dt>
                  <dd className="text-primary">{activeEvent.backend} (16.8 ms/frame)</dd>
                </div>
              </dl>
            </div>

            <div className="p-3.5 rounded-xl bg-muted border border-border-subtle space-y-1">
              <div className="text-xs font-semibold text-primary">
                Giải thích AI (Explainable AI Trigger):
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Mô hình phát cảnh báo ĐỎ vì đường cong EAR (màu xanh lá) tụt xuống dưới ngưỡng cắt cá nhân 0.22 liên tục trong 2.4 giây (từ giây 3.8s đến 6.2s), đồng thời góc Pitch đầu cúi xuống -19.4°.
              </p>
            </div>
          </div>
        </div>

        {/* Lower Half: Full-width Synchronized Timeline Chart (10 seconds / 300 frames) */}
        <section
          aria-label="Đồ thị chuỗi thời gian đồng bộ 10 giây"
          className="bg-card border border-border rounded-xl p-5 space-y-4 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-primary" />
              <h2 className="text-base font-semibold uppercase tracking-wider text-foreground">
                Biến Thiên EAR, MAR &amp; Góc Đầu Pitch (10 Giây / 300 Frames)
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
              <span className="flex items-center gap-1.5 text-emerald-400">
                <span className="w-3 h-0.5 bg-emerald-400 inline-block" /> Đường EAR
              </span>
              <span className="flex items-center gap-1.5 text-rose-400">
                <span className="w-3 h-0.5 border-t border-dashed border-rose-500 inline-block" /> Ngưỡng EAR 0.22
              </span>
              <span className="flex items-center gap-1.5 text-primary">
                <span className="w-3 h-0.5 bg-primary inline-block" /> Góc Pitch cúi đầu
              </span>
              <span className="flex items-center gap-1.5 text-rose-400">
                <span className="w-3 h-2.5 bg-rose-500/25 border border-rose-500/50 inline-block" /> Vùng vi phạm (3.8s – 6.2s)
              </span>
            </div>
          </div>

          {/* Interactive SVG Chart */}
          <div className="relative bg-muted border border-border-subtle rounded-xl p-4">
            <svg
              viewBox="0 0 1000 220"
              className="w-full h-52 overflow-visible cursor-crosshair"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                setSelectedIdx(Math.round(ratio * 100));
              }}
            >
              {/* Horizontal Grid Lines */}
              {[0.1, 0.2, 0.3, 0.4].map((val) => {
                const y = 190 - (val / 0.4) * 160;
                return (
                  <g key={val}>
                    <line x1="0" y1={y} x2="1000" y2={y} stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
                    <text x="6" y={y - 4} fill="#64748B" fontSize="10" fontFamily="monospace">
                      EAR {val.toFixed(2)}
                    </text>
                  </g>
                );
              })}

              {/* Shaded Red Danger Zone from 3.8s (x=380) to 6.2s (x=620) */}
              <rect
                x="380"
                y="20"
                width="240"
                height="170"
                fill="rgba(239, 68, 68, 0.16)"
                stroke="rgba(239, 68, 68, 0.4)"
                rx="6"
              />
              <text
                x="500"
                y="36"
                textAnchor="middle"
                fill="#EF4444"
                fontSize="11"
                style={{ fontFamily: 'var(--font-sans), sans-serif', fontWeight: 700 }}
              >
                VI GIẤC NGỦ: 3.8s - 6.2s (EAR &lt; 0.22)
              </text>

              {/* Dashed Red Threshold Line at EAR = 0.22 */}
              <line
                x1="0"
                y1={190 - (0.22 / 0.4) * 160}
                x2="1000"
                y2={190 - (0.22 / 0.4) * 160}
                stroke="#EF4444"
                strokeWidth="1.5"
                strokeDasharray="6 4"
              />

              {/* Cyan Head Pitch Curve */}
              <polyline
                fill="none"
                stroke="#06B6D4"
                strokeWidth="2"
                points={TIME_SERIES_POINTS.map((pt, i) => {
                  const x = i * 10;
                  const y = 80 - pt.pitch * 4;
                  return `${x},${y}`;
                }).join(' ')}
              />

              {/* Green EAR Curve */}
              <polyline
                fill="none"
                stroke="#10B981"
                strokeWidth="2.5"
                points={TIME_SERIES_POINTS.map((pt, i) => {
                  const x = i * 10;
                  const y = 190 - (pt.ear / 0.4) * 160;
                  return `${x},${y}`;
                }).join(' ')}
              />

              {/* Current Frame Playhead Vertical Cursor */}
              <line
                x1={selectedIdx * 10}
                y1="15"
                x2={selectedIdx * 10}
                y2="195"
                stroke="#F9FAFB"
                strokeWidth="2"
              />
              <circle
                cx={selectedIdx * 10}
                cy={190 - (currentPoint.ear / 0.4) * 160}
                r="5"
                fill={currentPoint.ear < 0.22 ? '#EF4444' : '#10B981'}
                stroke="#090D16"
                strokeWidth="2"
              />

              {/* Time Axis Labels */}
              {[0, 2, 3.8, 5.0, 6.2, 8, 10].map((sec) => (
                <text
                  key={sec}
                  x={sec * 100}
                  y="212"
                  textAnchor="middle"
                  fill={sec >= 3.8 && sec <= 6.2 ? '#EF4444' : '#9CA3AF'}
                  fontSize="11"
                  fontFamily="monospace"
                >
                  {sec.toFixed(1)}s
                </text>
              ))}
            </svg>

            {/* Range Slider for smooth scrubbing */}
            <div className="mt-2 flex items-center gap-3">
              <span className="text-xs font-mono text-muted-foreground whitespace-nowrap">
                Tua từng frame:
              </span>
              <input
                aria-label="Thanh tua đồ thị chuỗi thời gian"
                type="range"
                min="0"
                max="100"
                value={selectedIdx}
                onChange={(e) => setSelectedIdx(Number(e.target.value))}
                className="w-full accent-primary cursor-pointer"
              />
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
