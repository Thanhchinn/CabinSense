'use client';

import DemoOnlyNotice from '@/components/DemoOnlyNotice';
import { DEMO_MODE } from '@/lib/demo-mode';
import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  CheckCircle2,
  Play,
  RotateCcw,
  Save,
  AlertTriangle,
  ScanFace,
  Sliders,
} from 'lucide-react';
import CabinHudCanvas from '@/components/CabinHudCanvas';
import { useCabinGuard } from '@/lib/cabinguard-context';
import { computeCalibrationBaseline } from '@/lib/cabinguard-logic';

const STEPS = [
  { id: 1, title: 'Bước 1: Căn chỉnh khung mặt & ánh sáng' },
  { id: 2, title: 'Bước 2: Đo độ mở mắt & miệng tự nhiên (5 giây)' },
  { id: 3, title: 'Bước 3: Chốt góc nhìn thẳng (Yaw/Pitch gốc)' },
];

export default function CalibrationPage() {
  if (!DEMO_MODE) {
    return (
      <DemoOnlyNotice
        feature="Hiệu chuẩn tài xế"
        reason="Trang này chỉ minh họa bằng mẫu EAR tổng hợp. Hiệu chuẩn thật: mở Giám sát, bật camera, nhìn thẳng về phía trước rồi bấm nút Hiệu chuẩn (5 giây)."
      />
    );
  }
  return <CalibrationPageDemo />;
}

function CalibrationPageDemo() {
  const router = useRouter();
  const { calibrationProfile, saveCalibrationProfile } = useCabinGuard();

  const [activeStep, setActiveStep] = useState<1 | 2 | 3>(2);
  const [frameCount, setFrameCount] = useState<number>(150);
  const [isSampling, setIsSampling] = useState<boolean>(false);
  const [outOfBounds, setOutOfBounds] = useState<boolean>(false);
  const [driverName, setDriverName] = useState<string>(calibrationProfile.driverName);
  const [measuredResult, setMeasuredResult] = useState({
    earBaseline: 0.32,
    earThreshold: 0.24,
    marBaseline: 0.18,
    marThreshold: 0.58,
    pitchBaseline: -4.5,
    yawBaseline: -1.2,
  });
  const [savedSuccess, setSavedSuccess] = useState<boolean>(false);

  useEffect(() => {
    if (!isSampling || outOfBounds) return;
    const timer = setInterval(() => {
      setFrameCount((prev) => {
        if (prev >= 150) {
          setIsSampling(false);
          setActiveStep(3);
          const syntheticSamples = Array.from({ length: 150 }, (_, i) =>
            i % 25 === 0 ? 0.14 : 0.32
          );
          const { earBaseline, earThreshold } = computeCalibrationBaseline(syntheticSamples);
          setMeasuredResult((m) => ({ ...m, earBaseline, earThreshold }));
          return 150;
        }
        return prev + 15;
      });
    }, 250);
    return () => clearInterval(timer);
  }, [isSampling, outOfBounds]);

  const handleStartSampling = () => {
    setSavedSuccess(false);
    setOutOfBounds(false);
    setActiveStep(2);
    setFrameCount(0);
    setIsSampling(true);
  };

  const handleReset = () => {
    setSavedSuccess(false);
    setOutOfBounds(false);
    setActiveStep(1);
    setFrameCount(0);
    setIsSampling(false);
  };

  const handleApplyAndReturn = () => {
    saveCalibrationProfile({
      driverName,
      earBaseline: measuredResult.earBaseline,
      earThreshold: measuredResult.earThreshold,
      marBaseline: measuredResult.marBaseline,
      marThreshold: measuredResult.marThreshold,
      pitchBaseline: measuredResult.pitchBaseline,
      yawBaseline: measuredResult.yawBaseline,
      calibratedAt: '25/10/2026 22:20',
    });
    setSavedSuccess(true);
    setTimeout(() => {
      router.push('/monitor');
    }, 900);
  };

  const progressPct = Math.round((frameCount / 150) * 100);

  return (
    <main className="flex-1 bg-background text-foreground py-6 px-4 sm:px-6 lg:px-8 selection:bg-primary/20 selection:text-primary">
      <div className="max-w-[1360px] mx-auto space-y-6">
        {/* Page Heading */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-foreground">
              Hiệu Chuẩn Sinh Trắc Học Tài Xế &amp; Góc Camera
            </h1>
            <p className="text-sm text-muted-foreground">
              Đo EAR chuẩn khi mắt mở tự nhiên (loại bỏ nhiễu chớp mắt bằng phân vị thứ 90) và góc Pitch/Yaw gốc trong 150 frames.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setOutOfBounds((v) => !v)}
              className={`h-9 px-3 rounded-lg border text-xs font-mono transition-colors ${
                outOfBounds
                  ? 'bg-warning-bg border-warning/40 text-amber-300'
                  : 'bg-muted border-border text-muted-foreground hover:text-foreground'
              }`}
            >
              {outOfBounds ? 'Mô phỏng: Lệch tâm Oval' : 'Mô phỏng góc lệch'}
            </button>
          </div>
        </div>

        {/* Top Stepper Bar (Surface Layer 1: Clean 1px border, shadow-xs) */}
        <section
          aria-label="Tiến trình hiệu chuẩn 3 bước"
          className="min-h-[56px] bg-card border border-border rounded-xl px-4 py-3 grid grid-cols-1 md:grid-cols-3 gap-3 items-center shadow-xs"
        >
          {STEPS.map((step) => {
            const isCurrent = activeStep === step.id;
            const isDone = activeStep > step.id || (step.id === 3 && frameCount === 150);
            return (
              <button
                key={step.id}
                type="button"
                onClick={() => setActiveStep(step.id as 1 | 2 | 3)}
                className={`px-3.5 py-2 rounded-lg border text-left flex items-center gap-2.5 transition-all ${
                  isCurrent
                    ? 'bg-muted border-primary/60 text-primary ring-1 ring-primary/30 shadow-xs'
                    : isDone
                    ? 'bg-muted/60 border-safe/40 text-emerald-400'
                    : 'bg-muted/40 border-border text-muted-foreground'
                }`}
              >
                <span className="w-6 h-6 rounded-full bg-card border border-current flex items-center justify-center font-mono text-xs font-bold shrink-0">
                  {step.id}
                </span>
                <span className="text-xs sm:text-sm font-medium truncate">{step.title}</span>
              </button>
            );
          })}
        </section>

        {/* Main 2-Column Split (60% Left Camera Guide - 40% Right Baseline Result Card) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column (7/12 ~ 60%) */}
          <div className="lg:col-span-7 bg-card border border-border rounded-xl p-5 space-y-4 shadow-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <ScanFace className="w-4 h-4 text-primary" />
                <span>Khung Căn Chỉnh Khuôn Mặt (Oval Alignment Guide)</span>
              </div>
              <span className="text-xs font-mono text-muted-foreground">
                {outOfBounds ? 'CẢNH BÁO: Lệch tâm Oval' : 'Tâm khuôn mặt: Đạt chuẩn'}
              </span>
            </div>

            <div className="rounded-xl border border-border overflow-hidden bg-muted">
              <CabinHudCanvas
                scenario="normal"
                severity={outOfBounds ? 'WARN' : 'SAFE'}
                ear={measuredResult.earBaseline}
                mar={measuredResult.marBaseline}
                perclos={2.4}
                yaw={measuredResult.yawBaseline}
                pitch={measuredResult.pitchBaseline}
                roll={0.0}
                fps={58.4}
                detMs={4.2}
                kptMs={6.8}
                stgcnMs={3.1}
                showOvalGuide={true}
                ovalOutOfBounds={outOfBounds}
                show17OmsKeypoints={false}
              />
            </div>

            {/* Sample Progress Bar & Instruction (Recessed Layer 2) */}
            <div className="bg-muted border border-border-subtle rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                <span className="text-foreground font-semibold">
                  Đang lấy mẫu: {frameCount}/150 frames ({progressPct}%)
                </span>
                <span className={frameCount === 150 ? 'text-emerald-400 font-bold' : 'text-primary'}>
                  {frameCount === 150
                    ? '100% Hoàn tất'
                    : isSampling
                    ? 'Đang thu thập 30 FPS...'
                    : 'Sẵn sàng đo'}
                </span>
              </div>

              <div className="w-full h-2 bg-card border border-border-subtle rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all ${
                    outOfBounds
                      ? 'bg-warning'
                      : frameCount === 150
                      ? 'bg-safe'
                      : 'bg-primary'
                  }`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              {outOfBounds ? (
                <div className="flex items-center gap-2 text-xs font-medium text-amber-300">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
                  <span>Vui lòng đưa khuôn mặt vào giữa khung Oval để tiếp tục thu thập mẫu.</span>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Vui lòng nhìn thẳng vào camera và chớp mắt tự nhiên trong 5 giây...
                </p>
              )}
            </div>
          </div>

          {/* Right Column (5/12 ~ 40%): Baseline Result Card */}
          <div className="lg:col-span-5 bg-card border border-border rounded-xl p-5 space-y-5 shadow-xs">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <Sliders className="w-4 h-4 text-primary" />
                <h2 className="text-sm font-semibold uppercase tracking-wider text-foreground">
                  Hồ Sơ Sinh Trắc Học Cá Nhân
                </h2>
              </div>
              <span className="text-xs font-mono text-emerald-400">Phân vị P90</span>
            </div>

            {/* Driver Profile Name Input */}
            <div className="space-y-1.5">
              <label htmlFor="driver-name-input" className="block text-xs text-muted-foreground">
                Tên Hồ Sơ Tài Xế
              </label>
              <input
                id="driver-name-input"
                type="text"
                value={driverName}
                onChange={(e) => setDriverName(e.target.value)}
                className="w-full h-9 px-3 rounded-lg bg-muted border border-border focus:border-primary text-sm text-foreground outline-none transition-colors"
              />
            </div>

            {/* Biometric Baseline Readout Grid (Recessed Layer 2) */}
            <div className="grid grid-cols-2 gap-3 font-mono tabular-nums">
              <div className="bg-muted border border-border-subtle rounded-xl p-3.5 space-y-1">
                <div className="text-xs text-muted-foreground">EAR mở chuẩn</div>
                <div className="text-2xl font-bold text-foreground">
                  {measuredResult.earBaseline.toFixed(2)}
                </div>
                <div className="text-[11px] text-muted-foreground/70">Trung bình 150 frames</div>
              </div>

              <div className="bg-muted border border-primary/40 rounded-xl p-3.5 space-y-1 shadow-xs">
                <div className="text-xs text-primary font-medium">Ngưỡng cảnh báo mới</div>
                <div className="text-2xl font-bold text-emerald-400">
                  {measuredResult.earThreshold.toFixed(2)}
                </div>
                <div className="text-[11px] text-muted-foreground">= 75% EAR mở chuẩn</div>
              </div>

              <div className="bg-muted border border-border-subtle rounded-xl p-3.5 space-y-1">
                <div className="text-xs text-muted-foreground">MAR ngậm / ngáp</div>
                <div className="text-lg font-bold text-foreground">
                  {measuredResult.marBaseline.toFixed(2)} / {measuredResult.marThreshold.toFixed(2)}
                </div>
                <div className="text-[11px] text-muted-foreground/70">Chuẩn khẩu hình miệng</div>
              </div>

              <div className="bg-muted border border-border-subtle rounded-xl p-3.5 space-y-1">
                <div className="text-xs text-muted-foreground">Góc Pitch / Yaw gốc</div>
                <div className="text-lg font-bold text-foreground">
                  {measuredResult.pitchBaseline.toFixed(1)}° / {measuredResult.yawBaseline.toFixed(1)}°
                </div>
                <div className="text-[11px] text-muted-foreground/70">Bù góc đặt camera</div>
              </div>
            </div>

            {/* Success Banner */}
            {(frameCount === 150 || savedSuccess) && (
              <div className="p-3.5 rounded-xl bg-safe-bg border border-safe/30 text-xs text-emerald-300 flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
                <span>
                  Hiệu chuẩn hoàn tất! Ngưỡng EAR cá nhân đã cập nhật thành{' '}
                  <strong className="font-mono text-emerald-300">{measuredResult.earThreshold.toFixed(2)}</strong>.
                </span>
              </div>
            )}

            {/* Action Buttons */}
            <div className="space-y-2.5 pt-1">
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={handleStartSampling}
                  className="h-9 px-3.5 rounded-lg bg-muted hover:bg-card text-primary border border-primary/40 font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors shadow-xs"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Bắt Đầu Đo (5s)</span>
                </button>

                <button
                  type="button"
                  onClick={handleReset}
                  className="h-9 px-3.5 rounded-lg bg-muted hover:bg-card text-muted-foreground hover:text-foreground border border-border font-medium text-xs flex items-center justify-center gap-1.5 transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Đo Lại</span>
                </button>
              </div>

              {/* 1 Primary CTA */}
              <button
                type="button"
                onClick={handleApplyAndReturn}
                className="w-full h-10 px-4 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground font-bold text-sm flex items-center justify-center gap-2 transition-all shadow-xs active:scale-[0.99]"
              >
                <Save className="w-4 h-4" />
                <span>Lưu &amp; Quay Lại Giám Sát (/monitor)</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
