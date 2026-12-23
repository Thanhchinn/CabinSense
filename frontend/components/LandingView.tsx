'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  Eye,
  Users,
  Smartphone,
  ShieldCheck,
  ArrowRight,
  Play,
  FileSearch,
  CheckCircle2,
  GitBranch,
  FileCode2,
  Activity,
} from 'lucide-react';
import CabinHudCanvas from '@/components/CabinHudCanvas';
import { useCabinGuard } from '@/lib/cabinguard-context';
import type { SimulationScenario } from '@/lib/cabinguard-logic';

const FEATURE_CARDS = [
  {
    id: 'dms',
    title: '1. Giám Sát Tài Xế (DMS)',
    href: '/monitor',
    icon: Eye,
    metrics: [
      'MediaPipe FaceLandmarker (478 3D + 52 Blendshapes → 50 điểm HUD)',
      'Đo EAR, MAR & PERCLOS 60s theo trọng số thời gian (warmup 30s)',
      'Ước lượng góc đầu 3D (solvePnP) + hiệu chuẩn cá nhân 5 giây',
    ],
  },
  {
    id: 'oms',
    title: '2. Giám Sát Khoang Lái (OMS)',
    href: '/monitor',
    icon: Users,
    metrics: [
      'YOLOv11n-Pose 17 COCO Keypoints đếm tối đa 5 người trong cabin',
      'Liên kết driver_hint từ DMS để gắn đúng 1 tài xế & phân 5 ghế ngồi',
      'Kiểm tra dây an toàn 3 điểm quang học dọc đường chéo vai–hông',
    ],
  },
  {
    id: 'action',
    title: '3. Xác Nhận 2 Tầng & Hộp Đen',
    href: '/events',
    icon: Smartphone,
    metrics: [
      'Two-Stage Phone Confirmation: Pose Cue + YOLOv11n trên ROI quanh tay',
      'Safety FSM 5 trạng thái theo từng Episode + CameraHealthMonitor (blake2b)',
      'Hộp đen JpegRingBuffer + PyAV xuất clip H.264 MP4 ±5s & đồ thị SQLite',
    ],
  },
  {
    id: 'edge',
    title: '4. Edge AI, Bảo Mật & Kiểm Thử',
    href: '/pipeline',
    icon: ShieldCheck,
    metrics: [
      'Chạy biên ~30 FPS (~28–32 ms CPU, ~350 MB RAM), camera On-Demand',
      'Bearer Token, One-time WS Ticket, HMAC Signed Media URLs & Auto Retention',
      '141 test tự động (pytest + Vitest) & Golden-Video Eval 13 kịch bản',
    ],
  },
];

export default function LandingView() {
  const [previewScenario, setPreviewScenario] = useState<SimulationScenario>('normal');
  const { backendConnectionState, systemStatus } = useCabinGuard();

  const previewStats =
    previewScenario === 'drowsy'
      ? { ear: 0.13, mar: 0.19, perclos: 22.4, yaw: -4.2, pitch: -18.5, severity: 'DANGER' as const }
      : previewScenario === 'yawning'
      ? { ear: 0.25, mar: 0.68, perclos: 9.8, yaw: -1.5, pitch: 2.1, severity: 'WARN' as const }
      : { ear: 0.31, mar: 0.18, perclos: 4.2, yaw: -3.2, pitch: 1.8, severity: 'SAFE' as const };

  return (
    <main className="flex-1 flex flex-col justify-between bg-[#0B0F19]">
      <div className="max-w-[1400px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-10 space-y-8">
        {/* Hero Section: 2 Columns */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch bg-[#111827] border border-[#1F2937] rounded-[8px] p-6 lg:p-8">
          {/* Left Column */}
          <div className="lg:col-span-7 flex flex-col justify-between space-y-6">
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono tracking-wider">
                <span className="text-[#06B6D4]">COMPUTER VISION &amp; EDGE AI</span>
                <span className="text-[#64748B]">·</span>
                <span className="text-[#9CA3AF]">IN-CABIN DMS &amp; OMS</span>
                <span className="text-[#64748B]">·</span>
                {backendConnectionState === 'online' ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[11px] font-semibold">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    FastAPI :8000 Live ({systemStatus?.device || 'CPU'})
                  </span>
                ) : backendConnectionState === 'checking' ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#06B6D4]/15 border border-[#06B6D4]/30 text-[#06B6D4] text-[11px]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#06B6D4] animate-spin" />
                    Đang kết nối :8000...
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-400 text-[11px]">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                    Backend Offline
                  </span>
                )}
              </div>

              <h1
                className="text-2xl sm:text-3xl lg:text-[32px] font-bold text-[#F9FAFB] leading-[1.25] tracking-tight"
                style={{ textWrap: 'balance' }}
              >
                Hệ Thống Edge AI Giám Sát Tài Xế (DMS) &amp; Hành Khách Khoang Lái (OMS) Thời Gian Thực
              </h1>

              <p className="text-sm sm:text-base text-[#9CA3AF] leading-relaxed max-w-2xl">
                Giải pháp thị giác máy tính xử lý 100% tại biên (30 FPS trên CPU), kết hợp MediaPipe FaceLandmarker, YOLOv11n-Pose, xác nhận điện thoại 2 tầng (YOLOv11n ROI) và hộp đen bằng chứng H.264 lấy chuẩn tham chiếu Euro NCAP 2024–2026.
              </p>

              {/* 4 Real Tech Stack Specs */}
              <div className="pt-1 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-mono text-[#F9FAFB] border-y border-[#1F2937] py-3">
                <span className="text-[#06B6D4] font-semibold">MediaPipe 478→50 Landmarks</span>
                <span className="text-[#64748B]">/</span>
                <span>YOLOv11n-Pose 17 Kpts</span>
                <span className="text-[#64748B]">/</span>
                <span>Two-Stage YOLOv11n Phone</span>
                <span className="text-[#64748B]">/</span>
                <span className="text-[#10B981]">PyAV H.264 Blackbox</span>
              </div>
            </div>

            {/* CTA Buttons & Quick Navigation */}
            <div className="space-y-4 pt-2">
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  href="/monitor"
                  className="h-10 px-5 rounded-[6px] bg-[#06B6D4] hover:bg-[#06B6D4]/90 text-[#0B0F19] font-bold text-sm flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>Bắt Đầu Giám Sát Live</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>

                <Link
                  href="/events"
                  className="h-10 px-4 rounded-[6px] bg-[#1E293B] hover:bg-[#1E293B]/80 text-[#F9FAFB] border border-[#06B6D4]/50 font-medium text-sm flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <FileSearch className="w-4 h-4 text-[#06B6D4]" />
                  <span>Nhật Ký Sự Kiện &amp; Clip H.264</span>
                </Link>

                <Link
                  href="/pipeline"
                  className="h-10 px-4 rounded-[6px] bg-[#0B0F19] hover:bg-[#1E293B] text-[#9CA3AF] hover:text-[#F9FAFB] border border-[#1F2937] font-medium text-sm flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <GitBranch className="w-4 h-4 text-[#06B6D4]" />
                  <span>Kiến Trúc &amp; Model Registry</span>
                </Link>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs text-[#9CA3AF] font-mono tabular-nums">
                <span>Luồng chuẩn:</span>
                <Link href="/monitor" className="text-[#06B6D4] hover:underline">
                  1. Giám sát &amp; Hiệu chuẩn 5s (/monitor)
                </Link>
                <span>→</span>
                <Link href="/events" className="text-[#06B6D4] hover:underline">
                  2. Nhật ký pháp y (/events)
                </Link>
                <span>→</span>
                <Link href="/settings" className="text-[#06B6D4] hover:underline">
                  3. Ngưỡng an toàn (/settings)
                </Link>
              </div>
            </div>
          </div>

          {/* Right Column: Interactive HUD Preview Card */}
          <div className="lg:col-span-5 flex flex-col justify-between bg-[#0B0F19] border border-[#1F2937] rounded-[8px] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#06B6D4]" />
                <span className="text-xs font-semibold uppercase tracking-wider text-[#F9FAFB]">
                  Mô Phỏng Telemetry Buồng Lái
                </span>
              </div>

              <div className="flex items-center gap-1 bg-[#111827] p-0.5 rounded border border-[#1F2937]">
                <button
                  type="button"
                  onClick={() => setPreviewScenario('normal')}
                  className={`px-2 py-1 rounded text-[11px] font-mono transition-colors ${
                    previewScenario === 'normal'
                      ? 'bg-[#1E293B] text-[#10B981] border border-[#10B981]/40'
                      : 'text-[#9CA3AF] hover:text-[#F9FAFB]'
                  }`}
                >
                  Tỉnh táo
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewScenario('yawning')}
                  className={`px-2 py-1 rounded text-[11px] font-mono transition-colors ${
                    previewScenario === 'yawning'
                      ? 'bg-[#1E293B] text-[#F59E0B] border border-[#F59E0B]/40'
                      : 'text-[#9CA3AF] hover:text-[#F9FAFB]'
                  }`}
                >
                  Ngáp
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewScenario('drowsy')}
                  className={`px-2 py-1 rounded text-[11px] font-mono transition-colors ${
                    previewScenario === 'drowsy'
                      ? 'bg-[#1E293B] text-[#EF4444] border border-[#EF4444]/40'
                      : 'text-[#9CA3AF] hover:text-[#F9FAFB]'
                  }`}
                >
                  Buồn ngủ
                </button>
              </div>
            </div>

            <CabinHudCanvas
              scenario={previewScenario}
              severity={previewStats.severity}
              ear={previewStats.ear}
              mar={previewStats.mar}
              perclos={previewStats.perclos}
              yaw={previewStats.yaw}
              pitch={previewStats.pitch}
              roll={-0.5}
              fps={30.0}
              detMs={16.5}
              kptMs={12.4}
              stgcnMs={0.0}
              compactMode={true}
            />

            {/* Floating Telemetry Readout Bar */}
            <div className="grid grid-cols-4 gap-2 bg-[#111827] border border-[#1F2937] rounded-[6px] p-2.5 font-mono tabular-nums text-center">
              <div>
                <div className="text-[11px] text-[#9CA3AF]">EAR</div>
                <div
                  className={`text-sm font-bold ${
                    previewStats.ear < 0.22 ? 'text-[#EF4444]' : 'text-[#10B981]'
                  }`}
                >
                  {previewStats.ear.toFixed(2)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#9CA3AF]">MAR</div>
                <div
                  className={`text-sm font-bold ${
                    previewStats.mar > 0.55 ? 'text-[#F59E0B]' : 'text-[#F9FAFB]'
                  }`}
                >
                  {previewStats.mar.toFixed(2)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#9CA3AF]">PERCLOS</div>
                <div
                  className={`text-sm font-bold ${
                    previewStats.perclos >= 15 ? 'text-[#EF4444]' : 'text-[#10B981]'
                  }`}
                >
                  {previewStats.perclos.toFixed(1)}%
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#9CA3AF]">TỐC ĐỘ</div>
                <div className="text-sm font-bold text-[#06B6D4]">30 FPS</div>
              </div>
            </div>
          </div>
        </section>

        {/* 4 Core Feature Cards Grid */}
        <section aria-label="4 Tính năng cốt lõi" className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold uppercase tracking-wider text-[#F9FAFB] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#06B6D4]" />
              <span>Kiến Trúc 4 Phân Hệ Cốt Lõi (DMS · OMS · Blackbox · Edge Security)</span>
            </h2>
            <Link
              href="/pipeline"
              className="text-xs font-mono text-[#06B6D4] hover:underline flex items-center gap-1"
            >
              <span>Xem chi tiết công thức &amp; sơ đồ Pipeline</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {FEATURE_CARDS.map((card) => {
              const IconComponent = card.icon;
              return (
                <Link
                  key={card.id}
                  href={card.href}
                  className="group bg-[#111827] hover:bg-[#1E293B]/75 border border-[#1F2937] hover:border-[#06B6D4]/50 rounded-[8px] p-5 flex flex-col justify-between transition-colors"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="w-9 h-9 rounded-[6px] bg-[#0B0F19] border border-[#1F2937] flex items-center justify-center text-[#06B6D4] group-hover:border-[#06B6D4]/50">
                        <IconComponent className="w-4 h-4" />
                      </span>
                      <ArrowRight className="w-4 h-4 text-[#64748B] group-hover:text-[#06B6D4] transition-colors" />
                    </div>

                    <h3 className="text-base font-semibold text-[#F9FAFB] group-hover:text-[#06B6D4] transition-colors">
                      {card.title}
                    </h3>

                    <ul className="space-y-2 text-xs text-[#9CA3AF] leading-relaxed">
                      {card.metrics.map((m, idx) => (
                        <li key={idx} className="flex items-start gap-2">
                          <span className="text-[#06B6D4] font-mono mt-0.5">·</span>
                          <span>{m}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="pt-4 mt-4 border-t border-[#1F2937] flex items-center justify-between text-xs font-mono text-[#06B6D4]">
                    <span>Mở phân hệ</span>
                    <span>{card.href}</span>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      </div>

      {/* Footer */}
      <footer className="h-auto sm:h-12 bg-[#111827] border-t border-[#1F2937] px-4 lg:px-8 py-3 sm:py-0 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#9CA3AF]">
        <div className="flex flex-wrap items-center gap-4">
          <span className="font-medium text-[#F9FAFB]">
            CabinGuard AI v1.1 — Edge AI DMS &amp; OMS System
          </span>
          <span className="text-[#64748B]">·</span>
          <Link href="/pipeline" className="hover:text-[#06B6D4] flex items-center gap-1 transition-colors">
            <GitBranch className="w-3.5 h-3.5" />
            <span>Kiến trúc &amp; Model Registry</span>
          </Link>
          <span className="text-[#64748B]">·</span>
          <Link href="/pipeline#math-spec" className="hover:text-[#06B6D4] flex items-center gap-1 transition-colors">
            <FileCode2 className="w-3.5 h-3.5" />
            <span>Tài liệu Kỹ thuật &amp; Công thức</span>
          </Link>
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px] text-[#10B981]">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>FastAPI + WebSocket 30Hz + Edge CV: Sẵn sàng</span>
        </div>
      </footer>
    </main>
  );
}
