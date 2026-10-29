'use client';

import DemoOnlyNotice from '@/components/DemoOnlyNotice';
import { DEMO_MODE } from '@/lib/demo-mode';
import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  Upload,
  Play,
  Pause,
  Download,
  AlertTriangle,
  Film,
  CheckCircle2,
  ArrowRight,
} from 'lucide-react';
import CabinHudCanvas from '@/components/CabinHudCanvas';
import { useCabinGuard } from '@/lib/cabinguard-context';
import { apiClient } from '@/lib/api-client';
import type { BackendEngine, SimulationScenario } from '@/lib/cabinguard-logic';

interface SampleVideoPreset {
  id: string;
  title: string;
  subtitle: string;
  scenario: SimulationScenario;
  totalFrames: number;
  durationSec: number;
  avgFps: number;
  drowsyCount: number;
  yawnCount: number;
  phoneCount: number;
  occupants: number;
  ear: number;
  mar: number;
  perclos: number;
  yaw: number;
  pitch: number;
  markers: {
    sec: number;
    timeLabel: string;
    label: string;
    severity: 'DANGER' | 'WARN';
    scenario: SimulationScenario;
    eventId: string;
  }[];
}

const SAMPLE_VIDEOS: SampleVideoPreset[] = [
  {
    id: 'sample-1',
    title: 'Mẫu 1: Tài xế ngủ gật ban đêm IR',
    subtitle: 'Camera hồng ngoại 720p · 60s (1,800 frames)',
    scenario: 'drowsy',
    totalFrames: 1800,
    durationSec: 60,
    avgFps: 84.5,
    drowsyCount: 2,
    yawnCount: 1,
    phoneCount: 0,
    occupants: 2,
    ear: 0.14,
    mar: 0.20,
    perclos: 18.2,
    yaw: -4.0,
    pitch: -18.5,
    markers: [
      {
        sec: 8,
        timeLabel: '00:08s',
        label: 'Ngáp mệt mỏi (MAR 0.66)',
        severity: 'WARN',
        scenario: 'yawning',
        eventId: 'EVT-2026-0890',
      },
      {
        sec: 14,
        timeLabel: '00:14s',
        label: 'Vi giấc ngủ lần 1 (EAR 0.13 - 2.1s)',
        severity: 'DANGER',
        scenario: 'drowsy',
        eventId: 'EVT-2026-0892',
      },
      {
        sec: 42,
        timeLabel: '00:42s',
        label: 'Buồn ngủ sâu (PERCLOS 22.4%)',
        severity: 'DANGER',
        scenario: 'drowsy',
        eventId: 'EVT-2026-0887',
      },
    ],
  },
  {
    id: 'sample-2',
    title: 'Mẫu 2: Vừa lái vừa dùng điện thoại',
    subtitle: 'Camera RGB góc rộng · Phát hiện Cell Phone + ST-GCN',
    scenario: 'phone',
    totalFrames: 1800,
    durationSec: 60,
    avgFps: 86.2,
    drowsyCount: 0,
    yawnCount: 0,
    phoneCount: 2,
    occupants: 2,
    ear: 0.28,
    mar: 0.19,
    perclos: 5.4,
    yaw: -18.0,
    pitch: -21.0,
    markers: [
      {
        sec: 12,
        timeLabel: '00:12s',
        label: 'Rời mắt khỏi đường (Yaw -34°)',
        severity: 'WARN',
        scenario: 'distracted',
        eventId: 'EVT-2026-0889',
      },
      {
        sec: 27,
        timeLabel: '00:27s',
        label: 'Dùng điện thoại khi lái (Conf 0.92)',
        severity: 'DANGER',
        scenario: 'phone',
        eventId: 'EVT-2026-0891',
      },
    ],
  },
  {
    id: 'sample-3',
    title: 'Mẫu 3: Đeo kính gọng dày & Ngáp',
    subtitle: 'Kiểm thử bù che khuất PoseC3D / Heatmap (occluded=1)',
    scenario: 'occlusion',
    totalFrames: 1500,
    durationSec: 50,
    avgFps: 82.0,
    drowsyCount: 0,
    yawnCount: 3,
    phoneCount: 0,
    occupants: 1,
    ear: 0.27,
    mar: 0.64,
    perclos: 9.2,
    yaw: 2.0,
    pitch: -2.5,
    markers: [
      {
        sec: 18,
        timeLabel: '00:18s',
        label: 'Ngáp khi đeo kính râm (MAR 0.64)',
        severity: 'WARN',
        scenario: 'yawning',
        eventId: 'EVT-2026-0886',
      },
    ],
  },
  {
    id: 'sample-4',
    title: 'Mẫu 4: Gia đình 4 người & Quên dây đai OMS',
    subtitle: 'YOLOv11-Pose 17 Kpts · Cảnh báo dây an toàn ghế phụ',
    scenario: 'unbelted',
    totalFrames: 1800,
    durationSec: 60,
    avgFps: 79.8,
    drowsyCount: 0,
    yawnCount: 1,
    phoneCount: 0,
    occupants: 4,
    ear: 0.31,
    mar: 0.18,
    perclos: 4.1,
    yaw: -1.5,
    pitch: 1.0,
    markers: [
      {
        sec: 10,
        timeLabel: '00:10s',
        label: 'Hành khách ghế phụ chưa cài dây đai (!)',
        severity: 'WARN',
        scenario: 'unbelted',
        eventId: 'EVT-2026-0888',
      },
    ],
  },
];

export default function UploadVideoPage() {
  if (!DEMO_MODE) {
    return (
      <DemoOnlyNotice
        feature="Kiểm thử video"
        reason="Kết quả phân tích video hiện là dữ liệu mẫu cố định, chưa chạy mô hình trên video tải lên."
      />
    );
  }
  return <UploadVideoPageDemo />;
}

function UploadVideoPageDemo() {
  const { activeBackend, setActiveBackend } = useCabinGuard();
  const [selectedSample, setSelectedSample] = useState<SampleVideoPreset>(SAMPLE_VIDEOS[0]);
  const [currentSec, setCurrentSec] = useState<number>(14);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isProcessingBatch, setIsProcessingBatch] = useState<boolean>(false);
  const [batchProgress, setBatchProgress] = useState<number>(100);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [downloadMessage, setDownloadMessage] = useState<string | null>(null);

  // Batch inference progress simulation
  useEffect(() => {
    if (!isProcessingBatch) return;
    const timer = setInterval(() => {
      setBatchProgress((prev) => {
        if (prev >= 100) {
          setIsProcessingBatch(false);
          return 100;
        }
        return prev + 16;
      });
    }, 220);
    return () => clearInterval(timer);
  }, [isProcessingBatch]);

  // Video playback scrubber timer
  useEffect(() => {
    if (!isPlaying) return;
    const timer = setInterval(() => {
      setCurrentSec((prev) => (prev >= selectedSample.durationSec ? 0 : prev + 1));
    }, 450);
    return () => clearInterval(timer);
  }, [isPlaying, selectedSample.durationSec]);

  const handleSelectSample = (sample: SampleVideoPreset) => {
    setUploadError(null);
    setUploadedFileName(null);
    setSelectedSample(sample);
    setBatchProgress(36);
    setIsProcessingBatch(true);
    setCurrentSec(sample.markers[0]?.sec ?? 10);
    setIsPlaying(false);

    // Call real backend video analysis API
    apiClient
      .analyzeVideo(sample.id)
      .then((res) => {
        if (res && res.markers) {
          // Sync with real backend analysis results
          setSelectedSample((prev) => ({
            ...prev,
            avgFps: res.avg_fps,
            ear: res.ear_avg,
            mar: res.mar_avg,
            perclos: res.perclos_avg,
          }));
        }
      })
      .catch(() => {});
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const maxBytes = 200 * 1024 * 1024;
    const validExt = /\.(mp4|avi|webm)$/i.test(file.name);
    if (file.size > maxBytes || !validExt) {
      setUploadError(
        'File vượt quá 200MB hoặc định dạng codec không hỗ trợ. Vui lòng chọn file MP4/WebM (H.264).'
      );
      return;
    }
    setUploadError(null);
    setUploadedFileName(file.name);
    setBatchProgress(20);
    setIsProcessingBatch(true);
  };

  const activeMarker = selectedSample.markers.find((m) => Math.abs(m.sec - currentSec) <= 2);
  const currentFrame = Math.min(
    selectedSample.totalFrames,
    Math.round((currentSec / selectedSample.durationSec) * selectedSample.totalFrames)
  );

  return (
    <main className="flex-1 bg-[#0B0F19] py-6 px-4 sm:px-6 lg:px-8">
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Heading */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-[#F9FAFB]">
              Kiểm Thử &amp; Phân Tích Video Có Sẵn (Offline Batch Testing)
            </h1>
            <p className="text-sm text-[#9CA3AF]">
              Tải lên video dashcam thực tế hoặc chạy 4 bộ kịch bản chuẩn (IR ban đêm, dùng điện thoại, đeo kính râm, đông người OMS).
            </p>
          </div>

          {/* Backend Engine Selector */}
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-[#9CA3AF]">Backend xử lý:</span>
            <select
              aria-label="Chọn Backend xử lý video"
              value={activeBackend}
              onChange={(e) => setActiveBackend(e.target.value as BackendEngine)}
              className="h-9 px-3 rounded-[4px] bg-[#111827] border border-[#334155] focus:border-[#06B6D4] text-xs font-mono text-[#06B6D4] font-semibold outline-none"
            >
              <option value="TensorRT FP16">TensorRT FP16 (84.5 FPS)</option>
              <option value="ONNX Runtime">ONNX Runtime (52.1 FPS)</option>
              <option value="PyTorch FP32">PyTorch FP32 (28.4 FPS)</option>
            </select>
          </div>
        </div>

        {/* Top Upload & Sample Bar (2 Columns) */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {/* Left: Drag & Drop Upload Zone (5/12) */}
          <div className="lg:col-span-5 bg-[#111827] border border-[#1F2937] rounded-[8px] p-4 flex flex-col justify-between space-y-3">
            <label
              htmlFor="video-upload-input"
              className="flex-1 border-2 border-dashed border-[#334155] hover:border-[#06B6D4] rounded-[6px] p-5 flex flex-col items-center justify-center text-center cursor-pointer transition-colors bg-[#0B0F19]/60"
            >
              <Upload className="w-7 h-7 text-[#06B6D4] mb-2" />
              <span className="text-sm font-semibold text-[#F9FAFB]">
                {uploadedFileName
                  ? `Đã chọn: ${uploadedFileName}`
                  : 'Kéo thả video hoặc bấm để chọn file (.mp4, .webm, .avi)'}
              </span>
              <span className="text-xs font-mono text-[#9CA3AF] mt-1">
                Giới hạn: 200MB | Độ phân giải khuyến nghị: 720p/1080p
              </span>
              <input
                id="video-upload-input"
                type="file"
                accept=".mp4,.webm,.avi"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>

            <div className="flex items-center justify-between text-xs">
              <span className="text-[#9CA3AF] font-mono">Codec hỗ trợ: H.264 / VP9</span>
              <button
                type="button"
                onClick={() =>
                  setUploadError(
                    'File vượt quá 200MB hoặc định dạng codec không hỗ trợ. Vui lòng chọn file MP4/WebM (H.264).'
                  )
                }
                className="text-[#F59E0B] hover:underline font-mono text-[11px]"
              >
                Test Lỗi Định Dạng/200MB
              </button>
            </div>

            {uploadError && (
              <div
                role="alert"
                className="p-2.5 rounded bg-[#EF4444]/15 border border-[#EF4444] text-xs text-[#EF4444] flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{uploadError}</span>
              </div>
            )}
          </div>

          {/* Right: 4 Built-in Sample Scenario Buttons (7/12) */}
          <div className="lg:col-span-7 bg-[#111827] border border-[#1F2937] rounded-[8px] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#F9FAFB] flex items-center gap-1.5">
                <Film className="w-4 h-4 text-[#06B6D4]" />
                <span>Chạy Video Mẫu Có Sẵn (4 Kịch Bản Thực Tế)</span>
              </span>
              <span className="text-xs font-mono text-[#10B981]">Click 1 lần chạy ngay</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {SAMPLE_VIDEOS.map((sample) => {
                const active = selectedSample.id === sample.id;
                return (
                  <button
                    key={sample.id}
                    type="button"
                    onClick={() => handleSelectSample(sample)}
                    className={`p-3 rounded-[6px] border text-left transition-colors flex flex-col justify-between ${
                      active
                        ? 'bg-[#1E293B] border-[#06B6D4] text-[#F9FAFB]'
                        : 'bg-[#0B0F19] border-[#1F2937] text-[#9CA3AF] hover:text-[#F9FAFB] hover:border-[#334155]'
                    }`}
                  >
                    <div className="text-xs sm:text-sm font-semibold text-[#F9FAFB]">
                      {sample.title}
                    </div>
                    <div className="text-[11px] font-mono text-[#9CA3AF] mt-1">
                      {sample.subtitle}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Processing Progress Banner (State 2 from Page 18) */}
        {isProcessingBatch && (
          <section className="bg-[#111827] border border-[#06B6D4] rounded-[8px] p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs font-mono tabular-nums">
              <span className="text-[#06B6D4] font-semibold">
                Đang chạy suy luận {activeBackend}: {Math.min(100, batchProgress)}% —{' '}
                {Math.round((Math.min(100, batchProgress) / 100) * selectedSample.totalFrames)}/
                {selectedSample.totalFrames} frames
              </span>
              <span className="text-[#10B981]">Tốc độ: 86 FPS</span>
            </div>
            <div className="w-full h-2 bg-[#0B0F19] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#06B6D4] transition-all"
                style={{ width: `${Math.min(100, batchProgress)}%` }}
              />
            </div>
          </section>
        )}

        {/* Middle Section: 65% Left Processed Video Player - 35% Right Batch Summary Card */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left 65% (8/12) */}
          <div className="lg:col-span-8 bg-[#111827] border border-[#1F2937] rounded-[8px] p-4 space-y-3">
            <div className="flex items-center justify-between text-xs font-mono tabular-nums">
              <span className="text-[#F9FAFB] font-semibold">{selectedSample.title}</span>
              <span className="text-[#06B6D4]">
                Frame {currentFrame}/{selectedSample.totalFrames} | EAR:{' '}
                {activeMarker ? '0.14' : selectedSample.ear.toFixed(2)} | PERCLOS:{' '}
                {selectedSample.perclos.toFixed(1)}%
              </span>
            </div>

            <CabinHudCanvas
              scenario={activeMarker ? activeMarker.scenario : selectedSample.scenario}
              severity={activeMarker ? activeMarker.severity : 'SAFE'}
              ear={activeMarker && activeMarker.scenario === 'drowsy' ? 0.13 : selectedSample.ear}
              mar={activeMarker && activeMarker.scenario === 'yawning' ? 0.68 : selectedSample.mar}
              perclos={selectedSample.perclos}
              yaw={selectedSample.yaw}
              pitch={selectedSample.pitch}
              roll={0.5}
              fps={selectedSample.avgFps}
              detMs={3.9}
              kptMs={5.8}
              stgcnMs={2.1}
              cameraLabel={`BATCH_PLAYER | Frame ${currentFrame}/${selectedSample.totalFrames} | 00:${String(currentSec).padStart(2, '0')}s`}
            />
          </div>

          {/* Right 35% (4/12): Batch Summary Card */}
          <div className="lg:col-span-4 bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-4">
              <h2 className="text-base font-semibold uppercase tracking-wider text-[#F9FAFB] border-b border-[#1F2937] pb-2.5">
                Báo Cáo Tổng Hợp Video
              </h2>

              <dl className="divide-y divide-[#1F2937] text-xs font-mono tabular-nums">
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-[#9CA3AF]">Tổng số frame đã quét</dt>
                  <dd className="text-[#F9FAFB] font-bold">
                    {selectedSample.totalFrames.toLocaleString()} frames
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-[#9CA3AF]">Tốc độ xử lý trung bình</dt>
                  <dd className="text-[#06B6D4] font-bold">{selectedSample.avgFps} FPS</dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-[#9CA3AF]">Số lần phát hiện Buồn ngủ</dt>
                  <dd
                    className={`font-bold ${
                      selectedSample.drowsyCount > 0 ? 'text-[#EF4444]' : 'text-[#10B981]'
                    }`}
                  >
                    {selectedSample.drowsyCount} lần
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-[#9CA3AF]">Số lần Ngáp mệt mỏi</dt>
                  <dd
                    className={`font-bold ${
                      selectedSample.yawnCount > 0 ? 'text-[#F59E0B]' : 'text-[#F9FAFB]'
                    }`}
                  >
                    {selectedSample.yawnCount} lần
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-[#9CA3AF]">Phát hiện Dùng điện thoại</dt>
                  <dd
                    className={`font-bold ${
                      selectedSample.phoneCount > 0 ? 'text-[#EF4444]' : 'text-[#10B981]'
                    }`}
                  >
                    {selectedSample.phoneCount} lần
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="font-sans text-[#9CA3AF]">Số người tối đa trong xe (OMS)</dt>
                  <dd className="text-[#F9FAFB] font-bold">{selectedSample.occupants} người</dd>
                </div>
              </dl>
            </div>

            <div className="space-y-2.5 pt-2">
              {downloadMessage && (
                <div className="p-2.5 rounded bg-[#10B981]/15 border border-[#10B981]/50 text-xs text-[#10B981] flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{downloadMessage}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  setDownloadMessage('Đã chuẩn bị file cabinguard_overlay_output.mp4!');
                  setTimeout(() => setDownloadMessage(null), 3500);
                }}
                className="w-full h-10 px-4 rounded-[6px] bg-[#06B6D4] hover:bg-[#06B6D4]/90 text-[#0B0F19] font-bold text-xs flex items-center justify-center gap-2 transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>Tải Video Đã Vẽ Overlay (.MP4)</span>
              </button>
            </div>
          </div>
        </div>

        {/* Bottom Section: Annotated Event Scrubber Timeline (100% width) */}
        <section
          aria-label="Dòng thời gian đánh dấu vi phạm"
          className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setIsPlaying((v) => !v)}
                className="h-8 px-3 rounded-[4px] bg-[#06B6D4] text-[#0B0F19] font-semibold text-xs flex items-center gap-1.5"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{isPlaying ? 'Tạm dừng' : 'Phát Video'}</span>
              </button>
              <span className="text-sm font-semibold text-[#F9FAFB]">
                Thanh Timeline Đánh Dấu Sự Kiện (Bấm vào Marker để nhảy tới giây vi phạm)
              </span>
            </div>

            <span className="font-mono tabular-nums text-xs text-[#9CA3AF]">
              Thời điểm: <strong className="text-[#06B6D4]">00:{String(currentSec).padStart(2, '0')}s</strong> / 00:{selectedSample.durationSec}s
            </span>
          </div>

          {/* Visual Timeline Bar with Red/Amber Markers */}
          <div className="relative pt-6 pb-2">
            <div className="h-3 w-full bg-[#0B0F19] border border-[#334155] rounded-full relative overflow-hidden">
              <div
                className="h-full bg-[#06B6D4]/40 transition-all"
                style={{ width: `${(currentSec / selectedSample.durationSec) * 100}%` }}
              />
            </div>

            {/* Event Markers on Timeline */}
            {selectedSample.markers.map((marker) => {
              const leftPct = (marker.sec / selectedSample.durationSec) * 100;
              return (
                <button
                  key={marker.sec}
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setCurrentSec(marker.sec);
                  }}
                  style={{ left: `${leftPct}%` }}
                  title={`${marker.timeLabel}: ${marker.label}`}
                  className={`absolute top-0 -translate-x-1/2 px-2 py-0.5 rounded text-[10px] font-mono font-bold border transition-transform hover:scale-105 ${
                    marker.severity === 'DANGER'
                      ? 'bg-[#EF4444] text-[#F9FAFB] border-[#EF4444]'
                      : 'bg-[#F59E0B] text-[#0B0F19] border-[#F59E0B]'
                  }`}
                >
                  {marker.timeLabel}
                </button>
              );
            })}
          </div>

          {/* Clickable Marker Pills List */}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            {selectedSample.markers.map((m) => (
              <div
                key={m.sec}
                className="flex items-center gap-2 bg-[#0B0F19] border border-[#1F2937] rounded-[6px] px-3 py-1.5 text-xs"
              >
                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setCurrentSec(m.sec);
                  }}
                  className="font-mono font-semibold text-[#F9FAFB] hover:text-[#06B6D4] flex items-center gap-1.5"
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      m.severity === 'DANGER' ? 'bg-[#EF4444]' : 'bg-[#F59E0B]'
                    }`}
                  />
                  <span>
                    [{m.timeLabel}] {m.label}
                  </span>
                </button>
                <span className="text-[#64748B]">|</span>
                <Link
                  href={`/events/${m.eventId}`}
                  className="font-mono text-[#06B6D4] hover:underline inline-flex items-center gap-0.5"
                >
                  <span>Pháp y</span>
                  <ArrowRight className="w-3 h-3" />
                </Link>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
