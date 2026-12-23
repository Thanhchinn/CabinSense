'use client';

import React, { useState } from 'react';
import {
  GitBranch,
  Calculator,
  ShieldAlert,
  ShieldCheck,
  ArrowRight,
  Layers,
} from 'lucide-react';
import { useCabinGuard } from '@/lib/cabinguard-context';

interface PipelineStageNode {
  id: 'input' | 'stage1' | 'stage2' | 'stage3' | 'output';
  stepLabel: string;
  title: string;
  subtitle: string;
  inputTensor: string;
  outputTensor: string;
  latencyLabel: string;
  description: string;
  relatedModels: string[];
}

const PIPELINE_NODES: PipelineStageNode[] = [
  {
    id: 'input',
    stepLabel: '1. Capture & Health',
    title: 'CameraStream + Health',
    subtitle: 'Drop-Oldest N=2 & JpegRingBuffer RAM',
    inputTensor: 'Webcam BGR [480, 640, 3] @ 30 FPS',
    outputTensor: 'Latest Frame + JPEG Q=80 Ring + HealthStatus',
    latencyLabel: '~1.0 ms (Thread riêng)',
    description:
      'Đọc camera On-Demand trên thread nền với Drop-Oldest RingBuffer (N=2) chống trễ tích lũy FIFO, đệm JPEG Q=80 trong RAM (nhẹ gấp 10–20× raw frame) và giám sát lỗi camera (mất tín hiệu, che ống kính, đứng hình bằng hash blake2b).',
    relatedModels: [],
  },
  {
    id: 'stage1',
    stepLabel: '2. DMS Engine',
    title: 'MediaPipe FaceLandmarker',
    subtitle: '478 3D Landmarks + 52 Blendshapes → 50 pts',
    inputTensor: 'RGB Frame [480, 640, 3] (MAX_FACES=3)',
    outputTensor: '50 Landmarks + EAR/MAR/PERCLOS + 3D Pose + driver_hint',
    latencyLabel: '~10–14 ms (CPU)',
    description:
      'Chọn khuôn mặt tài xế lớn nhất trong DRIVER_ROI, tính EAR/MAR tăng cường bằng Blendshapes, ước lượng góc đầu 3D (solvePnP + RQDecomp3x3), lọc EMA, tính PERCLOS 60s theo trọng số thời gian (từ RAW EAR) và truyền driver_hint sang OMS.',
    relatedModels: ['MediaPipe FaceLandmarker'],
  },
  {
    id: 'stage2',
    stepLabel: '3. OMS Engine',
    title: 'YOLOv11n-Pose (17 Kpts)',
    subtitle: 'Driver Binding, 5-Seat Map & Seatbelt',
    inputTensor: 'Resized Frame [1, 3, 320, 320] FP32',
    outputTensor: 'Person Bboxes + [N, 17, 3] Keypoints + Pose Cue',
    latencyLabel: '~14–18 ms (CPU)',
    description:
      'Phát hiện đa người trong khoang xe, dùng driver_hint gắn chính xác 1 tài xế, phân vùng 5 vị trí ghế, kiểm tra dây an toàn 3 điểm quang học dọc đường chéo vai–hông và phát hiện tư thế cầm điện thoại Tầng 1 kèm Hysteresis 6 frames.',
    relatedModels: ['YOLOv11n-Pose'],
  },
  {
    id: 'stage3',
    stepLabel: '4. Confirm & FSM',
    title: 'Two-Stage Phone + Safety FSM',
    subtitle: 'YOLOv11n ROI Crop & Episode State Machine',
    inputTensor: 'Hand ROI Crop [1, 3, 320, 320] (khi có Pose Cue)',
    outputTensor: 'Confirmed PhoneBox + FSM State (5 mức)',
    latencyLabel: '0 ms (lái thường) / ~12 ms (ROI)',
    description:
      'Chỉ cắt vùng vuông quanh tay chạy YOLOv11n (COCO class 67, giới hạn 5Hz + nhớ che khuất 1s) khi Tầng 1 có Pose Cue để loại bỏ báo giả gãi đầu/uống nước. Hợp nhất toàn bộ tín hiệu vào Safety FSM quản lý sự kiện theo từng Episode.',
    relatedModels: ['YOLOv11n (Class 67)'],
  },
  {
    id: 'output',
    stepLabel: '5. Stream & Blackbox',
    title: 'WebSocket 30Hz + PyAV H.264',
    subtitle: 'Canvas HUD + Clip ±5s + Auto Retention',
    inputTensor: 'FSM Episode + JpegRingBuffer [t-5s, t+5s]',
    outputTensor: 'Signed H.264 MP4 + SQLite Series + WS JSON',
    latencyLabel: '0 ms blocking (Worker nền)',
    description:
      'Stream telemetry 30Hz qua WebSocket bảo vệ bằng One-time Ticket & Origin check tới HTML5 Canvas HUD (validate bằng Zod). Khi mở Episode vi phạm, thread ClipRecorder nén clip H.264 (faststart) bất đồng bộ và tự dọn đĩa theo lịch 30 ngày / 5GB.',
    relatedModels: [],
  },
];

const MODEL_REGISTRY = [
  {
    name: 'MediaPipe FaceLandmarker',
    task: 'DMS 478 3D Landmarks (lọc 50 điểm HUD) + 52 Blendshapes',
    inputSize: 'RGB [480, 640, 3]',
    sizeSpec: '3.6 MB (FP16)',
    runtime: 'MediaPipe Tasks CPU',
    weights: 'face_landmarker.task (SHA-256 verified)',
    details: 'Google MediaPipe official · EAR/MAR + solvePnP 3D Pose + driver_hint',
  },
  {
    name: 'YOLOv11n-Pose',
    task: 'OMS Multi-Person Detection & 17 COCO Keypoints',
    inputSize: '[1, 3, 320, 320]',
    sizeSpec: '2.9M params · 6.0 MB',
    runtime: 'PyTorch CPU / CUDA',
    weights: 'yolo11n-pose.pt (SHA-256 verified)',
    details: 'Ultralytics v8.4.0 · COCO-Pose · 5-Seat Topology & Optical Seatbelt',
  },
  {
    name: 'YOLOv11n (Class 67)',
    task: 'Two-Stage Phone Confirmation trên vùng ROI quanh tay',
    inputSize: 'Crop [1, 3, 320, 320]',
    sizeSpec: '2.6M params · 5.4 MB',
    runtime: 'On-Demand (5Hz khi có Cue)',
    weights: 'yolo11n.pt (SHA-256 verified)',
    details: 'Ultralytics v8.4.0 · COCO Class 67 (cell phone) · 0 ms khi lái thường',
  },
];

export default function PipelineView() {
  const { activeBackend, backendConnectionState, systemStatus } = useCabinGuard();
  const [selectedNodeId, setSelectedNodeId] = useState<PipelineStageNode['id']>('stage3');

  const selectedNode =
    PIPELINE_NODES.find((n) => n.id === selectedNodeId) || PIPELINE_NODES[3];

  return (
    <main className="flex-1 bg-[#0B0F19] py-6 px-4 sm:px-6 lg:px-8">
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Heading */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-[#F9FAFB]">
              Kiến Trúc Hệ Thống, Danh Mục Mô Hình AI &amp; Công Thức Toán Học
            </h1>
            <p className="text-sm text-[#9CA3AF]">
              Tài liệu kỹ thuật đồng bộ trực tiếp với mã nguồn: Bấm vào từng khối trong Pipeline để kiểm tra luồng dữ liệu, độ trễ thực tế và mô hình tương ứng.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#111827] border border-[#1F2937] text-xs font-mono">
              <span
                className={`w-2 h-2 rounded-full ${
                  backendConnectionState === 'online'
                    ? 'bg-emerald-400 animate-pulse'
                    : 'bg-amber-400'
                }`}
              />
              <span className="text-[#9CA3AF]">Runtime:</span>
              <span className="text-[#06B6D4] font-semibold">
                {systemStatus?.active_engine || activeBackend}
              </span>
              <span className="text-[#64748B]">·</span>
              <span className="text-emerald-400 font-semibold">
                {systemStatus?.device || 'CPU'}
              </span>
            </span>
          </div>
        </div>

        {/* Area 1: Interactive 5-Stage End-to-End Pipeline Block Diagram */}
        <section
          aria-label="Sơ đồ luồng xử lý Edge AI"
          className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 space-y-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold uppercase tracking-wider text-[#F9FAFB] flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-[#06B6D4]" />
              <span>Sơ Đồ Luồng Xử Lý Edge AI Thời Gian Thực (End-to-End Pipeline)</span>
            </h2>
            <span className="text-xs font-mono text-[#06B6D4]">
              Click vào từng khối để xem Input / Output
            </span>
          </div>

          {/* Horizontal on Desktop, Vertical on Mobile */}
          <div className="grid grid-cols-1 lg:grid-cols-5 gap-3 items-stretch">
            {PIPELINE_NODES.map((node, index) => {
              const isSelected = node.id === selectedNodeId;
              return (
                <div key={node.id} className="flex flex-col lg:flex-row items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedNodeId(node.id)}
                    className={`w-full h-full p-4 rounded-[8px] border text-left transition-all flex flex-col justify-between ${
                      isSelected
                        ? 'bg-[#1E293B] border-2 border-[#06B6D4] text-[#F9FAFB]'
                        : 'bg-[#0B0F19] border-[#1F2937] text-[#9CA3AF] hover:border-[#334155] hover:text-[#F9FAFB]'
                    }`}
                  >
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-mono uppercase tracking-wider text-[#06B6D4]">
                        {node.stepLabel}
                      </div>
                      <div className="text-sm font-bold text-[#F9FAFB]">{node.title}</div>
                      <div className="text-xs text-[#9CA3AF]">{node.subtitle}</div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-[#1F2937] font-mono text-[11px] text-[#10B981]">
                      {node.latencyLabel}
                    </div>
                  </button>

                  {index < PIPELINE_NODES.length - 1 && (
                    <ArrowRight className="w-4 h-4 text-[#06B6D4] shrink-0 rotate-90 lg:rotate-0 my-1 lg:my-0" />
                  )}
                </div>
              );
            })}
          </div>

          {/* Selected Node Data Inspector Box */}
          <div
            data-testid="pipeline-tensor-inspector"
            className="bg-[#0B0F19] border border-[#06B6D4]/50 rounded-[6px] p-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center"
          >
            <div className="lg:col-span-5 space-y-1">
              <div className="text-xs font-mono text-[#06B6D4] uppercase">
                Đang chọn: {selectedNode.stepLabel} — {selectedNode.title}
              </div>
              <p className="text-xs text-[#9CA3AF] leading-relaxed">
                {selectedNode.description}
              </p>
            </div>

            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-xs">
              <div className="bg-[#111827] border border-[#1F2937] rounded p-3">
                <div className="text-[11px] text-[#9CA3AF]">Đầu Vào (Input):</div>
                <div className="text-[#F9FAFB] font-bold mt-1">{selectedNode.inputTensor}</div>
              </div>
              <div className="bg-[#111827] border border-[#1F2937] rounded p-3">
                <div className="text-[11px] text-[#9CA3AF]">Đầu Ra (Output):</div>
                <div className="text-[#10B981] font-bold mt-1">{selectedNode.outputTensor}</div>
              </div>
            </div>
          </div>
        </section>

        {/* Area 2: Model Registry Table */}
        <section className="bg-[#111827] border border-[#1F2937] rounded-[8px] overflow-hidden">
          <div className="p-4 border-b border-[#1F2937] flex items-center justify-between">
            <h2 className="text-base font-semibold uppercase tracking-wider text-[#F9FAFB] flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#06B6D4]" />
              <span>Danh Mục Mô Hình AI Thực Tế Trong Hệ Thống (Model Registry)</span>
            </h2>
            <span className="text-xs font-mono text-[#9CA3AF]">
              Tổng cộng: 3 mô hình phối hợp (~15.6 MB)
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-[#0B0F19] border-b border-[#1F2937] font-mono text-[#9CA3AF]">
                <tr>
                  <th className="py-3 px-4">Tên Mô Hình</th>
                  <th className="py-3 px-3">Tác Vụ Cụ Thể</th>
                  <th className="py-3 px-3">Kích Thước Input</th>
                  <th className="py-3 px-3">Quy Mô</th>
                  <th className="py-3 px-3">Runtime</th>
                  <th className="py-3 px-3">Trọng Số</th>
                  <th className="py-3 px-4">Nguồn &amp; Vai Trò</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1F2937] font-mono tabular-nums">
                {MODEL_REGISTRY.map((model) => {
                  const isHighlighted = selectedNode.relatedModels.includes(model.name);
                  return (
                    <tr
                      key={model.name}
                      className={`transition-colors ${
                        isHighlighted
                          ? 'bg-[#06B6D4]/15 text-[#F9FAFB]'
                          : 'hover:bg-[#1E293B]/60 text-[#9CA3AF]'
                      }`}
                    >
                      <td className="py-3 px-4 font-bold text-[#06B6D4] whitespace-nowrap">
                        {model.name}
                      </td>
                      <td className="py-3 px-3 font-sans text-[#F9FAFB]">{model.task}</td>
                      <td className="py-3 px-3 whitespace-nowrap">{model.inputSize}</td>
                      <td className="py-3 px-3 text-[#F9FAFB] font-semibold whitespace-nowrap">
                        {model.sizeSpec}
                      </td>
                      <td className="py-3 px-3 text-[#10B981] font-semibold whitespace-nowrap">
                        {model.runtime}
                      </td>
                      <td className="py-3 px-3 text-[11px]">{model.weights}</td>
                      <td className="py-3 px-4 font-sans text-[#F9FAFB]">{model.details}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Area 3: 3 Technical & Privacy Explanation Cards */}
        <section id="math-spec" className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Card 1: Mathematical Formulas EAR, MAR & PERCLOS */}
          <div className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 space-y-4">
            <div className="flex items-center gap-2 text-base font-semibold text-[#F9FAFB]">
              <Calculator className="w-4 h-4 text-[#06B6D4]" />
              <h3>1. Công Thức EAR, MAR &amp; PERCLOS</h3>
            </div>

            {/* 6-Point Eye Diagram SVG */}
            <div className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-3 flex items-center justify-center">
              <svg viewBox="0 0 260 95" className="w-full h-24">
                <polygon
                  points="30,48 85,20 155,20 210,48 155,76 85,76"
                  fill="rgba(16, 185, 129, 0.1)"
                  stroke="#10B981"
                  strokeWidth="2"
                />
                <line x1="30" y1="48" x2="210" y2="48" stroke="#06B6D4" strokeWidth="1.5" strokeDasharray="4 3" />
                <line x1="85" y1="20" x2="85" y2="76" stroke="#EF4444" strokeWidth="1.5" strokeDasharray="3 3" />
                <line x1="155" y1="20" x2="155" y2="76" stroke="#EF4444" strokeWidth="1.5" strokeDasharray="3 3" />
                {[
                  { x: 30, y: 48, lbl: 'p1' },
                  { x: 85, y: 20, lbl: 'p2' },
                  { x: 155, y: 20, lbl: 'p3' },
                  { x: 210, y: 48, lbl: 'p4' },
                  { x: 155, y: 76, lbl: 'p5' },
                  { x: 85, y: 76, lbl: 'p6' },
                ].map((pt) => (
                  <g key={pt.lbl}>
                    <circle cx={pt.x} cy={pt.y} r="4" fill="#F9FAFB" />
                    <text
                      x={pt.x + 6}
                      y={pt.y - 6}
                      fill="#06B6D4"
                      fontSize="11"
                      fontFamily="monospace"
                      fontWeight="bold"
                    >
                      {pt.lbl}
                    </text>
                  </g>
                ))}
              </svg>
            </div>

            <div className="space-y-2 text-xs text-[#9CA3AF] leading-relaxed">
              <div className="p-2.5 rounded bg-[#0B0F19] border border-[#1F2937] font-mono text-[#10B981]">
                EAR = (||p2 - p6|| + ||p3 - p5||) / (2 * ||p1 - p4||)
              </div>
              <p>
                • <strong className="text-[#F9FAFB]">EAR &amp; MAR tăng cường Blendshapes:</strong> Kết hợp hình học mí mắt/môi với xác suất <code className="font-mono text-[#06B6D4]">eyeBlink</code> &amp; <code className="font-mono text-[#06B6D4]">jawOpen</code>. Ngủ gật khi EAR &lt; ngưỡng cá nhân &ge; 1.5s; ngáp khi MAR &gt; 0.55 &ge; 1.2s.
              </p>
              <p>
                • <strong className="text-[#F9FAFB]">PERCLOS 60s theo trọng số thời gian:</strong> Tính trên <strong>RAW EAR</strong> (không qua EMA), cần 30s warmup mới đánh giá và tự reset sau 10s mất mặt. Báo động khi PERCLOS &ge; 15%.
              </p>
            </div>
          </div>

          {/* Card 2: False-Positive Defense & Camera Health */}
          <div className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 space-y-4">
            <div className="flex items-center gap-2 text-base font-semibold text-[#F9FAFB]">
              <ShieldAlert className="w-4 h-4 text-[#F59E0B]" />
              <h3>2. Chống Báo Giả &amp; Sức Khỏe Camera</h3>
            </div>

            <div className="space-y-3 text-xs text-[#9CA3AF] leading-relaxed">
              <div className="p-3 rounded bg-[#0B0F19] border border-[#1F2937] font-mono text-[#F59E0B]">
                Pose Cue (Hysteresis) → YOLOv11n ROI Crop (5Hz)
              </div>
              <p>
                • <strong className="text-[#F9FAFB]">Xác nhận điện thoại 2 tầng:</strong> Tư thế tay gần tai/mặt/ngực chỉ đóng vai trò đề xuất; sự kiện <code className="font-mono text-[#EF4444]">PHONE_USE</code> chỉ kích hoạt khi YOLOv11n thực sự nhìn thấy điện thoại quanh bàn tay, loại bỏ báo giả gãi đầu/uống nước.
              </p>
              <p>
                • <strong className="text-[#F9FAFB]">Hiệu chuẩn 5s &amp; 3D Head Pose:</strong> Lọc phân vị P20–P90 để đặt ngưỡng EAR cá nhân, trừ bù góc lắp đặt camera (yaw0, pitch0) sau giải <code className="font-mono text-[#06B6D4]">solvePnP + RQDecomp3x3</code>.
              </p>
              <p>
                • <strong className="text-[#F9FAFB]">CameraHealthMonitor:</strong> Báo lỗi <code className="font-mono text-[#F59E0B]">CAMERA_FAULT</code> khi mất tín hiệu (&gt;1.5s), ống kính bị che (std &lt; 6.0) hoặc cảm biến đứng hình (hash <code className="font-mono text-[#06B6D4]">blake2b</code> trùng tuyệt đối 3s).
              </p>
            </div>
          </div>

          {/* Card 3: Privacy-by-Design & Security Hardening */}
          <div className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 space-y-4">
            <div className="flex items-center gap-2 text-base font-semibold text-[#F9FAFB]">
              <ShieldCheck className="w-4 h-4 text-[#10B981]" />
              <h3>3. Bảo Mật &amp; Quyền Riêng Tư (Privacy)</h3>
            </div>

            <div className="space-y-3 text-xs text-[#9CA3AF] leading-relaxed">
              <div className="p-3 rounded bg-[#0B0F19] border border-[#10B981]/40 font-mono text-[#10B981]">
                100% Edge Local · Bearer + WS Ticket + HMAC Media
              </div>
              <p>
                • <strong className="text-[#F9FAFB]">Xử lý hoàn toàn tại biên:</strong> Toàn bộ suy luận diễn ra cục bộ trên RAM thiết bị biên, camera bật/tắt On-Demand theo kết nối, không đẩy khuôn mặt lên đám mây.
              </p>
              <p>
                • <strong className="text-[#F9FAFB]">Hộp đen không chặn luồng:</strong> Đệm <code className="font-mono text-[#06B6D4]">JpegRingBuffer</code> trong RAM (nhẹ gấp 10–20×) chỉ xuất clip H.264 MP4 ±5s khi FSM mở Episode, kèm cơ chế tự dọn sau 30 ngày / trần 5GB.
              </p>
              <p>
                • <strong className="text-[#F9FAFB]">Kiểm soát truy cập:</strong> REST dùng Bearer Token, WebSocket dùng One-time Ticket (TTL 30s) + Origin allow-list, ảnh/clip bằng chứng đặt tên UUID phục vụ qua chữ ký HMAC-SHA256 (TTL 5 phút).
              </p>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
