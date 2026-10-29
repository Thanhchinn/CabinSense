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
    <main className="flex-1 bg-background text-foreground py-6 px-4 sm:px-6 lg:px-8 selection:bg-primary/20 selection:text-primary">
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Heading */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-foreground">
              Benchmark Hiệu Năng Edge AI (PyTorch vs ONNX vs TensorRT)
            </h1>
            <p className="text-sm text-muted-foreground">
              Đo đạc trực tiếp thông lượng (FPS), độ trễ từng chặng (Detection, Landmark, ST-GCN), mức chiếm dụng VRAM và độ giữ nguyên độ chính xác OKS/NME.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setCpuFallbackMode((v) => !v)}
            className={`h-9 px-3 rounded-lg border text-xs font-mono transition-colors self-start sm:self-auto ${
              cpuFallbackMode
                ? 'bg-warning-bg border-warning/50 text-amber-300'
                : 'bg-muted border-border text-muted-foreground hover:text-foreground'
            }`}
          >
            {cpuFallbackMode ? 'Đang bật: CPU Fallback Mode' : 'Giả lập Chế độ CPU Fallback'}
          </button>
        </div>

        {/* CPU Fallback Warning Banner */}
        {cpuFallbackMode && (
          <div className="p-3.5 rounded-xl bg-warning-bg border border-warning/40 text-xs text-amber-300 flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
            <span>
              Không phát hiện GPU CUDA. Hệ thống tự động chuyển sang so sánh PyTorch CPU vs ONNX Runtime (OpenVINO / XNNPACK).
            </span>
          </div>
        )}

        {/* Top Benchmark Control Bar (Surface Layer 1: Clean 1px border, shadow-xs) */}
        <section
          aria-label="Cấu hình bài test Benchmark"
          className="bg-card border border-border rounded-xl p-4 flex flex-wrap items-center justify-between gap-4 shadow-xs"
        >
          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Nguồn dữ liệu chuẩn"
              value={datasetSource}
              onChange={(e) => setDatasetSource(e.target.value)}
              className="h-9 px-3 rounded-lg bg-muted border border-border text-xs text-foreground outline-none cursor-pointer focus:border-primary transition-colors"
            >
              <option value="Chuỗi 500 frames Cabin 720p chuẩn">
                Chuỗi 500 frames Cabin 720p chuẩn
              </option>
              <option value="Video Test 1080p (Đông người OMS)">
                Video Test 1080p (Đông người OMS)
              </option>
            </select>

            <div className="flex items-center p-0.5 rounded-lg bg-muted border border-border font-mono text-xs">
              {(['640x640', '480x480'] as const).map((res) => (
                <button
                  key={res}
                  type="button"
                  onClick={() => setInputRes(res)}
                  className={`px-3 py-1 rounded-md transition-all ${
                    inputRes === res
                      ? 'bg-card text-primary font-bold shadow-xs border border-border/80'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {res}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <label className="flex items-center gap-1.5 cursor-pointer hover:text-foreground transition-colors select-none">
                <input
                  type="checkbox"
                  checked={runPyTorch}
                  onChange={(e) => setRunPyTorch(e.target.checked)}
                  className="accent-primary"
                />
                <span>PyTorch FP32</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer hover:text-foreground transition-colors select-none">
                <input
                  type="checkbox"
                  checked={runOnnx}
                  onChange={(e) => setRunOnnx(e.target.checked)}
                  className="accent-primary"
                />
                <span>ONNX Runtime CUDA</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer hover:text-foreground transition-colors select-none">
                <input
                  type="checkbox"
                  checked={runTrt}
                  onChange={(e) => setRunTrt(e.target.checked)}
                  className="accent-primary"
                />
                <span>TensorRT FP16</span>
              </label>
            </div>
          </div>

          <button
            type="button"
            onClick={handleRunBenchmark}
            disabled={benchmarkStage !== 0}
            className="h-9 px-4 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-60 text-primary-foreground font-bold text-xs flex items-center gap-2 transition-colors whitespace-nowrap shadow-xs active:scale-[0.98]"
          >
            <Play className="w-4 h-4 fill-current" />
            <span>
              {benchmarkStage === 0 ? 'Chạy Benchmark Tự Động' : 'Đang đo hiệu năng...'}
            </span>
          </button>
        </section>

        {/* Running Progress Banner */}
        {benchmarkStage !== 0 && (
          <div className="bg-card border border-primary/50 rounded-xl p-4 space-y-2 shadow-xs">
            <div className="flex items-center justify-between text-xs font-mono tabular-nums text-primary">
              <span>
                {benchmarkStage === 1
                  ? `1/3: Đang warm-up & đo PyTorch FP32 (${stageFrame}/500 frames)...`
                  : benchmarkStage === 2
                  ? `2/3: Đang đo ONNX Runtime CUDA (${stageFrame}/500 frames)...`
                  : `3/3: Đang đo TensorRT FP16 (${stageFrame}/500 frames)...`}
              </span>
              <span>Khóa luồng webcam tạm thời để dành 100% GPU</span>
            </div>
            <div className="w-full h-1.5 bg-muted border border-border-subtle rounded-full overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-300"
                style={{ width: `${((benchmarkStage - 1) * 33 + (stageFrame / 500) * 33)}%` }}
              />
            </div>
          </div>
        )}

        {/* Middle Row 1: 3 Backend Comparison Winner Cards */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {/* Card 1: PyTorch FP32 */}
          <div className="bg-card border border-border rounded-xl p-5 space-y-3 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-muted-foreground">1. PyTorch FP32 (Baseline)</span>
              <span className="text-xs font-mono text-muted-foreground/70">1.0x</span>
            </div>
            <div className="text-3xl font-bold font-mono tabular-nums text-foreground">
              {pytorchFps} FPS
            </div>
            <div className="text-xs font-mono text-muted-foreground flex items-center justify-between pt-2 border-t border-border">
              <span>Độ trễ: 35.2 ms</span>
              <span>VRAM: 1,420 MB</span>
            </div>
          </div>

          {/* Card 2: ONNX Runtime */}
          <div className="bg-card border border-primary/50 rounded-xl p-5 space-y-3 shadow-xs ring-1 ring-primary/20">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-primary">
                2. ONNX Runtime (CUDA)
              </span>
              <span className="px-2 py-0.5 rounded-md bg-primary/15 text-primary text-xs font-mono font-bold">
                Tăng tốc 1.8x
              </span>
            </div>
            <div className="text-3xl font-bold font-mono tabular-nums text-primary">
              {onnxFps} FPS
            </div>
            <div className="text-xs font-mono text-muted-foreground flex items-center justify-between pt-2 border-t border-border">
              <span>Độ trễ: 19.2 ms</span>
              <span>VRAM: 680 MB</span>
            </div>
          </div>

          {/* Card 3: TensorRT FP16 (Winner) */}
          <div className="bg-card border-2 border-safe rounded-xl p-5 space-y-3 shadow-xs ring-1 ring-safe/30">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-safe flex items-center gap-1.5">
                <Award className="w-4 h-4" />
                <span>3. TensorRT FP16</span>
              </span>
              <span className="px-2.5 py-0.5 rounded-md bg-safe text-primary-foreground text-xs font-mono font-bold">
                TỐI ƯU NHẤT - Tăng tốc 3.3x
              </span>
            </div>
            <div className="text-3xl font-bold font-mono tabular-nums text-safe">
              {trtFps} FPS
            </div>
            <div className="text-xs font-mono text-muted-foreground flex items-center justify-between pt-2 border-t border-border">
              <span>Độ trễ: 10.5 ms</span>
              <span>VRAM: 410 MB (-71%)</span>
            </div>
          </div>
        </section>

        {/* Middle Row 2: 2 Charts */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Chart 1: Throughput FPS Comparison */}
          <section className="bg-card border border-border rounded-xl p-5 space-y-4 shadow-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-foreground flex items-center gap-2">
                <Gauge className="w-4 h-4 text-primary" />
                <span>So Sánh Tốc Độ Khung Hình (FPS - Càng cao càng tốt)</span>
              </h2>
              <span className="text-xs font-mono text-amber-400">Mốc Real-time: 30 FPS</span>
            </div>

            <div className="relative space-y-4 pt-2">
              {/* Vertical 30 FPS Real-time threshold marker line */}
              <div
                className="absolute top-0 bottom-0 border-l-2 border-dashed border-amber-500/70 z-10 pointer-events-none"
                style={{ left: '30%' }}
              >
                <span className="bg-muted text-amber-400 text-[10px] font-mono px-1.5 py-0.5 rounded border border-amber-500/40 -ml-6">
                  30 FPS
                </span>
              </div>

              {[
                { name: 'PyTorch FP32', fps: pytorchFps, color: 'bg-muted-foreground/50' },
                { name: 'ONNX Runtime', fps: onnxFps, color: 'bg-primary' },
                { name: 'TensorRT FP16', fps: trtFps, color: 'bg-safe' },
              ].map((row) => (
                <div key={row.name} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                    <span className="text-foreground font-medium">{row.name}</span>
                    <span className="font-bold text-foreground">{row.fps} FPS</span>
                  </div>
                  <div className="w-full h-5 bg-muted border border-border-subtle rounded-md overflow-hidden">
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
          <section className="bg-card border border-border rounded-xl p-5 space-y-4 shadow-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-foreground flex items-center gap-2">
                <Cpu className="w-4 h-4 text-primary" />
                <span>Phân Rã Độ Trễ Theo Chặng (ms - Càng thấp càng tốt)</span>
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
              <span className="flex items-center gap-1.5 text-primary">
                <span className="w-3 h-3 rounded-xs bg-primary inline-block" /> YOLOv11n Det
              </span>
              <span className="flex items-center gap-1.5 text-safe">
                <span className="w-3 h-3 rounded-xs bg-safe inline-block" /> 50-pt Face / 17-pt Pose
              </span>
              <span className="flex items-center gap-1.5 text-amber-400">
                <span className="w-3 h-3 rounded-xs bg-warning inline-block" /> ST-GCN Action
              </span>
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <span className="w-3 h-3 rounded-xs bg-muted-foreground/60 inline-block" /> Post-process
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
                    <span className="text-foreground font-medium">{item.name}</span>
                    <span className="text-muted-foreground">
                      Det {item.det} + Kpt {item.kpt} + ST-GCN {item.stgcn} + Post {item.post} ={' '}
                      <strong className="text-foreground">{item.total} ms</strong>
                    </span>
                  </div>
                  <div className="w-full h-5 bg-muted border border-border-subtle rounded-md overflow-hidden flex">
                    <div
                      style={{ width: `${(item.det / 40) * 100}%` }}
                      className="h-full bg-primary"
                      title={`YOLOv11n Detection: ${item.det}ms`}
                    />
                    <div
                      style={{ width: `${(item.kpt / 40) * 100}%` }}
                      className="h-full bg-safe"
                      title={`50-pt Face / 17-pt Pose: ${item.kpt}ms`}
                    />
                    <div
                      style={{ width: `${(item.stgcn / 40) * 100}%` }}
                      className="h-full bg-warning"
                      title={`ST-GCN Action: ${item.stgcn}ms`}
                    />
                    <div
                      style={{ width: `${(item.post / 40) * 100}%` }}
                      className="h-full bg-muted-foreground/60"
                      title={`Post-process: ${item.post}ms`}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Bottom Section: Detailed Metrics Matrix Table (8 Metrics) */}
        <section className="bg-card border border-border rounded-xl overflow-hidden shadow-xs">
          <div className="p-4 border-b border-border flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold uppercase tracking-wider text-foreground">
              Bảng Ma Trận Thông Số Kỹ Thuật Chi Tiết (8 Chỉ Số)
            </h2>

            <button
              type="button"
              onClick={handleApplyFastestBackend}
              className="h-9 px-4 rounded-lg bg-safe hover:bg-safe/90 text-primary-foreground font-bold text-xs flex items-center gap-2 transition-colors shadow-xs active:scale-[0.98]"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Áp Dụng Backend Nhanh Nhất Cho Live Monitor</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm font-mono tabular-nums">
              <thead className="bg-muted border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th className="py-3 px-4 font-sans">Chỉ số đo lường (Metric)</th>
                  <th className="py-3 px-4 text-right">PyTorch FP32</th>
                  <th className="py-3 px-4 text-right text-primary">ONNX Runtime (CUDA)</th>
                  <th className="py-3 px-4 text-right text-safe">TensorRT FP16 (Winner)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60 text-xs">
                <tr className="hover:bg-muted/40 transition-colors">
                  <td className="py-3 px-4 font-sans font-medium text-foreground">
                    1. Thông lượng trung bình (Throughput FPS)
                  </td>
                  <td className="py-3 px-4 text-right text-muted-foreground">{pytorchFps} FPS</td>
                  <td className="py-3 px-4 text-right text-primary font-semibold">
                    {onnxFps} FPS (1.8x)
                  </td>
                  <td className="py-3 px-4 text-right text-safe font-bold">
                    {trtFps} FPS (3.3x)
                  </td>
                </tr>
                <tr className="hover:bg-muted/40 transition-colors">
                  <td className="py-3 px-4 font-sans font-medium text-foreground">
                    2. Độ trễ End-to-End trung bình (Mean Latency)
                  </td>
                  <td className="py-3 px-4 text-right text-muted-foreground">35.2 ms</td>
                  <td className="py-3 px-4 text-right text-primary">19.2 ms</td>
                  <td className="py-3 px-4 text-right text-safe font-bold">10.5 ms</td>
                </tr>
                <tr className="hover:bg-muted/40 transition-colors">
                  <td className="py-3 px-4 font-sans font-medium text-foreground">
                    3. Độ trễ phân vị P95 (P95 Latency)
                  </td>
                  <td className="py-3 px-4 text-right text-muted-foreground">38.6 ms</td>
                  <td className="py-3 px-4 text-right text-primary">21.0 ms</td>
                  <td className="py-3 px-4 text-right text-safe font-bold">11.4 ms</td>
                </tr>
                <tr className="hover:bg-muted/40 transition-colors">
                  <td className="py-3 px-4 font-sans font-medium text-foreground">
                    4. Độ trễ phân vị P99 (P99 Latency)
                  </td>
                  <td className="py-3 px-4 text-right text-muted-foreground">41.9 ms</td>
                  <td className="py-3 px-4 text-right text-primary">22.8 ms</td>
                  <td className="py-3 px-4 text-right text-safe font-bold">12.2 ms</td>
                </tr>
                <tr className="hover:bg-muted/40 transition-colors">
                  <td className="py-3 px-4 font-sans font-medium text-foreground">
                    5. Bộ nhớ GPU VRAM chiếm dụng (MB)
                  </td>
                  <td className="py-3 px-4 text-right text-muted-foreground">1,420 MB</td>
                  <td className="py-3 px-4 text-right text-primary">680 MB</td>
                  <td className="py-3 px-4 text-right text-safe font-bold">
                    410 MB (-71.1%)
                  </td>
                </tr>
                <tr className="hover:bg-muted/40 transition-colors">
                  <td className="py-3 px-4 font-sans font-medium text-foreground">
                    6. Kích thước tổng file trọng số (Model Size)
                  </td>
                  <td className="py-3 px-4 text-right text-muted-foreground">48.6 MB (.pt)</td>
                  <td className="py-3 px-4 text-right text-primary">24.4 MB (.onnx)</td>
                  <td className="py-3 px-4 text-right text-safe font-bold">
                    12.8 MB (.engine)
                  </td>
                </tr>
                <tr className="hover:bg-muted/40 transition-colors">
                  <td className="py-3 px-4 font-sans font-medium text-foreground">
                    7. Sai số chuẩn hóa điểm mặt (50-pt Face NME ↓)
                  </td>
                  <td className="py-3 px-4 text-right text-muted-foreground">3.12%</td>
                  <td className="py-3 px-4 text-right text-primary">3.12%</td>
                  <td className="py-3 px-4 text-right text-safe font-bold">
                    3.14% (Δ +0.02%)
                  </td>
                </tr>
                <tr className="hover:bg-muted/40 transition-colors">
                  <td className="py-3 px-4 font-sans font-medium text-foreground">
                    8. Độ giữ nguyên độ chính xác khớp xương (COCO OKS-AP ↑)
                  </td>
                  <td className="py-3 px-4 text-right text-muted-foreground">100.0% (Ref)</td>
                  <td className="py-3 px-4 text-right text-primary">99.9%</td>
                  <td className="py-3 px-4 text-right text-safe font-bold">99.8%</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}
