'use client';

import DemoOnlyNotice from '@/components/DemoOnlyNotice';
import { DEMO_MODE } from '@/lib/demo-mode';
import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  Gauge,
  Play,
  Award,
  Cpu,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
} from 'lucide-react';
import { useCabinGuard } from '@/lib/cabinguard-context';
import { apiClient, type BenchmarkResultItem } from '@/lib/api-client';

export default function BenchmarkPage() {
  if (!DEMO_MODE) {
    return (
      <DemoOnlyNotice
        feature="Benchmark"
        reason="Số liệu ONNX/TensorRT, VRAM và độ chính xác hiện là ước lượng mô phỏng, chưa đo trên engine thật."
      />
    );
  }
  return <BenchmarkPageDemo />;
}

function BenchmarkPageDemo() {
  const router = useRouter();
  const { setActiveBackend } = useCabinGuard();

  const [datasetSource, setDatasetSource] = useState('Chuỗi 500 frames Cabin 720p chuẩn');
  const [inputRes, setInputRes] = useState<'640x640' | '480x480'>('640x640');
  const [runPyTorch, setRunPyTorch] = useState(true);
  const [runOnnx, setRunOnnx] = useState(true);
  const [runTrt, setRunTrt] = useState(true);
  const [cpuFallbackMode, setCpuFallbackMode] = useState(false);

  const [benchmarkStage, setBenchmarkStage] = useState<0 | 1 | 2 | 3>(0);
  const [stageFrame, setStageFrame] = useState(320);
  const [realResults, setRealResults] = useState<BenchmarkResultItem[] | null>(null);

  useEffect(() => {
    if (benchmarkStage === 0) return;
    const timer = setInterval(() => {
      setStageFrame((prev) => {
        if (prev >= 500) {
          if (benchmarkStage < 3) {
            setBenchmarkStage((s) => (s + 1) as 1 | 2 | 3);
            return 120;
          } else {
            setBenchmarkStage(0);
            return 500;
          }
        }
        return prev + 140;
      });
    }, 260);
    return () => clearInterval(timer);
  }, [benchmarkStage]);

  const handleRunBenchmark = async () => {
    setStageFrame(120);
    setBenchmarkStage(1);
    try {
      const res = await apiClient.runBenchmark({
        iterations: 25,
        resolution: inputRes,
        cpu_fallback: cpuFallbackMode,
      });
      if (res && res.results && res.results.length > 0) {
        setRealResults(res.results);
      }
    } catch {
      // Keep animated fallback
    }
  };

  const handleApplyFastestBackend = () => {
    setActiveBackend('TensorRT FP16');
    router.push('/monitor');
  };

  const scaleFactor = inputRes === '480x480' ? 1.18 : 1.0;
  const pytorchItem = realResults?.find((r) => r.engine.includes('PyTorch'));
  const onnxItem = realResults?.find((r) => r.engine.includes('ONNX'));
  const trtItem = realResults?.find((r) => r.engine.includes('TensorRT'));

  const pytorchFps = pytorchItem?.fps ?? Number(((cpuFallbackMode ? 11.2 : 28.4) * scaleFactor).toFixed(1));
  const onnxFps = onnxItem?.fps ?? Number(((cpuFallbackMode ? 24.8 : 52.1) * scaleFactor).toFixed(1));
  const trtFps = trtItem?.fps ?? Number(((cpuFallbackMode ? 42.5 : 94.6) * scaleFactor).toFixed(1));

  return (
    <main className="flex-1 bg-[#0B0F19] py-6 px-4 sm:px-6 lg:px-8">
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Heading */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-[#F9FAFB]">
              Benchmark Hiệu Năng Edge AI (PyTorch vs ONNX vs TensorRT)
            </h1>
            <p className="text-sm text-[#9CA3AF]">
              Đo đạc trực tiếp thông lượng (FPS), độ trễ từng chặng (Detection, Landmark, ST-GCN), mức chiếm dụng VRAM và độ giữ nguyên độ chính xác OKS/NME.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setCpuFallbackMode((v) => !v)}
            className={`h-9 px-3 rounded-[6px] border text-xs font-mono transition-colors self-start sm:self-auto ${
              cpuFallbackMode
                ? 'bg-[#F59E0B]/20 border-[#F59E0B] text-[#F59E0B]'
                : 'bg-[#111827] border-[#1F2937] text-[#9CA3AF] hover:text-[#F9FAFB]'
            }`}
          >
            {cpuFallbackMode ? 'Đang bật: CPU Fallback Mode' : 'Giả lập Chế độ CPU Fallback'}
          </button>
        </div>

        {/* CPU Fallback Warning Banner (State 3 from Page 21) */}
        {cpuFallbackMode && (
          <div className="p-3.5 rounded-[8px] bg-[#F59E0B]/15 border border-[#F59E0B] text-xs text-[#F59E0B] flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Không phát hiện GPU CUDA. Hệ thống tự động chuyển sang so sánh PyTorch CPU vs ONNX Runtime (OpenVINO / XNNPACK).
            </span>
          </div>
        )}

        {/* Top Benchmark Control Bar */}
        <section
          aria-label="Cấu hình bài test Benchmark"
          className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-4 flex flex-wrap items-center justify-between gap-4"
        >
          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Nguồn dữ liệu chuẩn"
              value={datasetSource}
              onChange={(e) => setDatasetSource(e.target.value)}
              className="h-9 px-3 rounded-[4px] bg-[#0B0F19] border border-[#334155] text-xs text-[#F9FAFB] outline-none"
            >
              <option value="Chuỗi 500 frames Cabin 720p chuẩn">
                Chuỗi 500 frames Cabin 720p chuẩn
              </option>
              <option value="Video Test 1080p (Đông người OMS)">
                Video Test 1080p (Đông người OMS)
              </option>
            </select>

            <div className="flex items-center p-1 rounded-[4px] bg-[#0B0F19] border border-[#1F2937] font-mono text-xs">
              {(['640x640', '480x480'] as const).map((res) => (
                <button
                  key={res}
                  type="button"
                  onClick={() => setInputRes(res)}
                  className={`px-2.5 py-1 rounded ${
                    inputRes === res
                      ? 'bg-[#1E293B] text-[#06B6D4] font-bold'
                      : 'text-[#9CA3AF] hover:text-[#F9FAFB]'
                  }`}
                >
                  {res}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-[#9CA3AF]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={runPyTorch}
                  onChange={(e) => setRunPyTorch(e.target.checked)}
                  className="accent-[#06B6D4]"
                />
                <span>PyTorch FP32</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={runOnnx}
                  onChange={(e) => setRunOnnx(e.target.checked)}
                  className="accent-[#06B6D4]"
                />
                <span>ONNX Runtime CUDA</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={runTrt}
                  onChange={(e) => setRunTrt(e.target.checked)}
                  className="accent-[#06B6D4]"
                />
                <span>TensorRT FP16</span>
              </label>
            </div>
          </div>

          <button
            type="button"
            onClick={handleRunBenchmark}
            disabled={benchmarkStage !== 0}
            className="h-9 px-4 rounded-[6px] bg-[#06B6D4] hover:bg-[#06B6D4]/90 disabled:opacity-60 text-[#0B0F19] font-bold text-xs flex items-center gap-2 transition-colors whitespace-nowrap"
          >
            <Play className="w-4 h-4 fill-current" />
            <span>
              {benchmarkStage === 0 ? 'Chạy Benchmark Tự Động' : 'Đang đo hiệu năng...'}
            </span>
          </button>
        </section>

        {/* Running Progress Banner */}
        {benchmarkStage !== 0 && (
          <div className="bg-[#111827] border border-[#06B6D4] rounded-[8px] p-4 space-y-2">
            <div className="flex items-center justify-between text-xs font-mono tabular-nums text-[#06B6D4]">
              <span>
                {benchmarkStage === 1
                  ? `1/3: Đang warm-up & đo PyTorch FP32 (${stageFrame}/500 frames)...`
                  : benchmarkStage === 2
                  ? `2/3: Đang đo ONNX Runtime CUDA (${stageFrame}/500 frames)...`
                  : `3/3: Đang đo TensorRT FP16 (${stageFrame}/500 frames)...`}
              </span>
              <span>Khóa luồng webcam tạm thời để dành 100% GPU</span>
            </div>
            <div className="w-full h-2 bg-[#0B0F19] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#06B6D4] transition-all"
                style={{ width: `${((benchmarkStage - 1) * 33 + (stageFrame / 500) * 33)}%` }}
              />
            </div>
          </div>
        )}

        {/* Middle Row 1: 3 Backend Comparison Winner Cards */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {/* Card 1: PyTorch FP32 */}
          <div className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-[#9CA3AF]">1. PyTorch FP32 (Baseline)</span>
              <span className="text-xs font-mono text-[#64748B]">1.0x</span>
            </div>
            <div className="text-3xl font-bold font-mono tabular-nums text-[#F9FAFB]">
              {pytorchFps} FPS
            </div>
            <div className="text-xs font-mono text-[#9CA3AF] flex items-center justify-between pt-2 border-t border-[#1F2937]">
              <span>Độ trễ: 35.2 ms</span>
              <span>VRAM: 1,420 MB</span>
            </div>
          </div>

          {/* Card 2: ONNX Runtime */}
          <div className="bg-[#111827] border border-[#06B6D4]/50 rounded-[8px] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-[#06B6D4]">
                2. ONNX Runtime (CUDA)
              </span>
              <span className="px-2 py-0.5 rounded bg-[#06B6D4]/15 text-[#06B6D4] text-xs font-mono font-bold">
                Tăng tốc 1.8x
              </span>
            </div>
            <div className="text-3xl font-bold font-mono tabular-nums text-[#06B6D4]">
              {onnxFps} FPS
            </div>
            <div className="text-xs font-mono text-[#9CA3AF] flex items-center justify-between pt-2 border-t border-[#1F2937]">
              <span>Độ trễ: 19.2 ms</span>
              <span>VRAM: 680 MB</span>
            </div>
          </div>

          {/* Card 3: TensorRT FP16 (Winner) */}
          <div className="bg-[#111827] border-2 border-[#10B981] rounded-[8px] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-[#10B981] flex items-center gap-1.5">
                <Award className="w-4 h-4" />
                <span>3. TensorRT FP16</span>
              </span>
              <span className="px-2.5 py-0.5 rounded bg-[#10B981] text-[#0B0F19] text-xs font-mono font-bold">
                TỐI ƯU NHẤT - Tăng tốc 3.3x
              </span>
            </div>
            <div className="text-3xl font-bold font-mono tabular-nums text-[#10B981]">
              {trtFps} FPS
            </div>
            <div className="text-xs font-mono text-[#9CA3AF] flex items-center justify-between pt-2 border-t border-[#1F2937]">
              <span>Độ trễ: 10.5 ms</span>
              <span>VRAM: 410 MB (-71%)</span>
            </div>
          </div>
        </section>

        {/* Middle Row 2: 2 Charts (Left: FPS Horizontal Bar Chart | Right: Stacked Stage Latency Breakdown) */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Chart 1: Throughput FPS Comparison */}
          <section className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-[#F9FAFB] flex items-center gap-2">
                <Gauge className="w-4 h-4 text-[#06B6D4]" />
                <span>So Sánh Tốc Độ Khung Hình (FPS - Càng cao càng tốt)</span>
              </h2>
              <span className="text-xs font-mono text-[#F59E0B]">Mốc Real-time: 30 FPS</span>
            </div>

            <div className="relative space-y-4 pt-2">
              {/* Vertical 30 FPS Real-time threshold marker line */}
              <div
                className="absolute top-0 bottom-0 border-l-2 border-dashed border-[#F59E0B] z-10 pointer-events-none"
                style={{ left: '30%' }}
              >
                <span className="bg-[#0B0F19] text-[#F59E0B] text-[10px] font-mono px-1.5 py-0.5 rounded border border-[#F59E0B]/40 -ml-6">
                  30 FPS
                </span>
              </div>

              {[
                { name: 'PyTorch FP32', fps: pytorchFps, color: 'bg-[#64748B]' },
                { name: 'ONNX Runtime', fps: onnxFps, color: 'bg-[#06B6D4]' },
                { name: 'TensorRT FP16', fps: trtFps, color: 'bg-[#10B981]' },
              ].map((row) => (
                <div key={row.name} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                    <span className="text-[#F9FAFB] font-medium">{row.name}</span>
                    <span className="font-bold text-[#F9FAFB]">{row.fps} FPS</span>
                  </div>
                  <div className="w-full h-6 bg-[#0B0F19] border border-[#1F2937] rounded-[4px] overflow-hidden">
                    <div
                      className={`h-full ${row.color} transition-all duration-300`}
                      style={{ width: `${Math.min(100, row.fps)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Chart 2: Stage Latency Breakdown (Stacked Bar Chart) */}
          <section className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-[#F9FAFB] flex items-center gap-2">
                <Cpu className="w-4 h-4 text-[#06B6D4]" />
                <span>Phân Rã Độ Trễ Theo Chặng (ms - Càng thấp càng tốt)</span>
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
              <span className="flex items-center gap-1.5 text-[#06B6D4]">
                <span className="w-3 h-3 rounded-xs bg-[#06B6D4] inline-block" /> YOLOv11n Det
              </span>
              <span className="flex items-center gap-1.5 text-[#10B981]">
                <span className="w-3 h-3 rounded-xs bg-[#10B981] inline-block" /> 50-pt Face / 17-pt Pose
              </span>
              <span className="flex items-center gap-1.5 text-[#F59E0B]">
                <span className="w-3 h-3 rounded-xs bg-[#F59E0B] inline-block" /> ST-GCN Action
              </span>
              <span className="flex items-center gap-1.5 text-[#9CA3AF]">
                <span className="w-3 h-3 rounded-xs bg-[#64748B] inline-block" /> Post-process
              </span>
            </div>

            <div className="space-y-4 pt-1">
              {[
                {
                  name: 'PyTorch FP32',
                  det: 14.2,
                  kpt: 13.8,
                  stgcn: 5.1,
                  post: 2.1,
                  total: 35.2,
                },
                {
                  name: 'ONNX Runtime',
                  det: 7.4,
                  kpt: 7.6,
                  stgcn: 2.8,
                  post: 1.4,
                  total: 19.2,
                },
                {
                  name: 'TensorRT FP16',
                  det: 3.8,
                  kpt: 4.1,
                  stgcn: 1.6,
                  post: 1.0,
                  total: 10.5,
                },
              ].map((item) => (
                <div key={item.name} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                    <span className="text-[#F9FAFB] font-medium">{item.name}</span>
                    <span className="text-[#9CA3AF]">
                      Det {item.det} + Kpt {item.kpt} + ST-GCN {item.stgcn} + Post {item.post} ={' '}
                      <strong className="text-[#F9FAFB]">{item.total} ms</strong>
                    </span>
                  </div>
                  <div className="w-full h-6 bg-[#0B0F19] border border-[#1F2937] rounded-[4px] overflow-hidden flex">
                    <div
                      style={{ width: `${(item.det / 40) * 100}%` }}
                      className="h-full bg-[#06B6D4]"
                      title={`YOLOv11n Detection: ${item.det}ms`}
                    />
                    <div
                      style={{ width: `${(item.kpt / 40) * 100}%` }}
                      className="h-full bg-[#10B981]"
                      title={`50-pt Face / 17-pt Pose: ${item.kpt}ms`}
                    />
                    <div
                      style={{ width: `${(item.stgcn / 40) * 100}%` }}
                      className="h-full bg-[#F59E0B]"
                      title={`ST-GCN Action: ${item.stgcn}ms`}
                    />
                    <div
                      style={{ width: `${(item.post / 40) * 100}%` }}
                      className="h-full bg-[#64748B]"
                      title={`Post-process: ${item.post}ms`}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Bottom Section: Detailed Metrics Matrix Table (8 Metrics) */}
        <section className="bg-[#111827] border border-[#1F2937] rounded-[8px] overflow-hidden">
          <div className="p-4 border-b border-[#1F2937] flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold uppercase tracking-wider text-[#F9FAFB]">
              Bảng Ma Trận Thông Số Kỹ Thuật Chi Tiết (8 Chỉ Số)
            </h2>

            <button
              type="button"
              onClick={handleApplyFastestBackend}
              className="h-9 px-4 rounded-[6px] bg-[#10B981] hover:bg-[#10B981]/90 text-[#0B0F19] font-bold text-xs flex items-center gap-2 transition-colors"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Áp Dụng Backend Nhanh Nhất Cho Live Monitor</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm font-mono tabular-nums">
              <thead className="bg-[#0B0F19] border-b border-[#1F2937] text-xs text-[#9CA3AF]">
                <tr>
                  <th className="py-3 px-4 font-sans">Chỉ số đo lường (Metric)</th>
                  <th className="py-3 px-4 text-right">PyTorch FP32</th>
                  <th className="py-3 px-4 text-right text-[#06B6D4]">ONNX Runtime (CUDA)</th>
                  <th className="py-3 px-4 text-right text-[#10B981]">TensorRT FP16 (Winner)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1F2937] text-xs">
                <tr className="hover:bg-[#1E293B]/50">
                  <td className="py-3 px-4 font-sans font-medium text-[#F9FAFB]">
                    1. Thông lượng trung bình (Throughput FPS)
                  </td>
                  <td className="py-3 px-4 text-right text-[#9CA3AF]">{pytorchFps} FPS</td>
                  <td className="py-3 px-4 text-right text-[#06B6D4] font-semibold">
                    {onnxFps} FPS (1.8x)
                  </td>
                  <td className="py-3 px-4 text-right text-[#10B981] font-bold">
                    {trtFps} FPS (3.3x)
                  </td>
                </tr>
                <tr className="hover:bg-[#1E293B]/50">
                  <td className="py-3 px-4 font-sans font-medium text-[#F9FAFB]">
                    2. Độ trễ End-to-End trung bình (Mean Latency)
                  </td>
                  <td className="py-3 px-4 text-right text-[#9CA3AF]">35.2 ms</td>
                  <td className="py-3 px-4 text-right text-[#06B6D4]">19.2 ms</td>
                  <td className="py-3 px-4 text-right text-[#10B981] font-bold">10.5 ms</td>
                </tr>
                <tr className="hover:bg-[#1E293B]/50">
                  <td className="py-3 px-4 font-sans font-medium text-[#F9FAFB]">
                    3. Độ trễ phân vị P95 (P95 Latency)
                  </td>
                  <td className="py-3 px-4 text-right text-[#9CA3AF]">38.6 ms</td>
                  <td className="py-3 px-4 text-right text-[#06B6D4]">21.0 ms</td>
                  <td className="py-3 px-4 text-right text-[#10B981] font-bold">11.4 ms</td>
                </tr>
                <tr className="hover:bg-[#1E293B]/50">
                  <td className="py-3 px-4 font-sans font-medium text-[#F9FAFB]">
                    4. Độ trễ phân vị P99 (P99 Latency)
                  </td>
                  <td className="py-3 px-4 text-right text-[#9CA3AF]">41.9 ms</td>
                  <td className="py-3 px-4 text-right text-[#06B6D4]">22.8 ms</td>
                  <td className="py-3 px-4 text-right text-[#10B981] font-bold">12.2 ms</td>
                </tr>
                <tr className="hover:bg-[#1E293B]/50">
                  <td className="py-3 px-4 font-sans font-medium text-[#F9FAFB]">
                    5. Bộ nhớ GPU VRAM chiếm dụng (MB)
                  </td>
                  <td className="py-3 px-4 text-right text-[#9CA3AF]">1,420 MB</td>
                  <td className="py-3 px-4 text-right text-[#06B6D4]">680 MB</td>
                  <td className="py-3 px-4 text-right text-[#10B981] font-bold">
                    410 MB (-71.1%)
                  </td>
                </tr>
                <tr className="hover:bg-[#1E293B]/50">
                  <td className="py-3 px-4 font-sans font-medium text-[#F9FAFB]">
                    6. Kích thước tổng file trọng số (Model Size)
                  </td>
                  <td className="py-3 px-4 text-right text-[#9CA3AF]">48.6 MB (.pt)</td>
                  <td className="py-3 px-4 text-right text-[#06B6D4]">24.4 MB (.onnx)</td>
                  <td className="py-3 px-4 text-right text-[#10B981] font-bold">
                    12.8 MB (.engine)
                  </td>
                </tr>
                <tr className="hover:bg-[#1E293B]/50">
                  <td className="py-3 px-4 font-sans font-medium text-[#F9FAFB]">
                    7. Sai số chuẩn hóa điểm mặt (50-pt Face NME ↓)
                  </td>
                  <td className="py-3 px-4 text-right text-[#9CA3AF]">3.12%</td>
                  <td className="py-3 px-4 text-right text-[#06B6D4]">3.12%</td>
                  <td className="py-3 px-4 text-right text-[#10B981] font-bold">
                    3.14% (Δ +0.02%)
                  </td>
                </tr>
                <tr className="hover:bg-[#1E293B]/50">
                  <td className="py-3 px-4 font-sans font-medium text-[#F9FAFB]">
                    8. Độ giữ nguyên độ chính xác khớp xương (COCO OKS-AP ↑)
                  </td>
                  <td className="py-3 px-4 text-right text-[#9CA3AF]">100.0% (Ref)</td>
                  <td className="py-3 px-4 text-right text-[#06B6D4]">99.9%</td>
                  <td className="py-3 px-4 text-right text-[#10B981] font-bold">99.8%</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}
