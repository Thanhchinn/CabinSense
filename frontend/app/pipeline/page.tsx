'use client';

import React, { useState } from 'react';
import {
  GitBranch,
  Cpu,
  Calculator,
  EyeOff,
  ShieldCheck,
  ArrowRight,
  Layers,
} from 'lucide-react';

interface PipelineStageNode {
  id: 'input' | 'stage1' | 'stage2' | 'stage3' | 'output';
  stepLabel: string;
  title: string;
  subtitle: string;
  inputTensor: string;
  outputTensor: string;
  latencyTrt: string;
  description: string;
  relatedModels: string[];
}

const PIPELINE_NODES: PipelineStageNode[] = [
  {
    id: 'input',
    stepLabel: 'Nguồn Đầu Vào',
    title: 'Luồng Video (30 FPS)',
    subtitle: 'IR / RGB Cabin Stream 1280x720',
    inputTensor: 'Raw Frame [1280, 720, 3] uint8',
    outputTensor: 'Normalized Tensor [B, 3, 640, 640] FP16',
    latencyTrt: '0.6 ms (CUDA Letterbox + Normalize)',
    description:
      'Thu nhận luồng hình ảnh từ camera hồng ngoại (IR) hoặc RGB góc rộng trong cabin, chuẩn hóa kích thước 640x640 trên GPU.',
    relatedModels: [],
  },
  {
    id: 'stage1',
    stepLabel: 'Tầng 1: Detection & Track',
    title: 'YOLOv11n + ByteTrack',
    subtitle: 'Phát hiện người, mặt, điện thoại & giữ Track ID',
    inputTensor: '[B, 3, 640, 640] FP16',
    outputTensor: 'Boxes [N, 6] (x1, y1, x2, y2, conf, cls_id) + TrackID',
    latencyTrt: '3.8 ms',
    description:
      'Phát hiện đồng thời toàn bộ hành khách trong khoang xe, vùng khuôn mặt tài xế và vật thể nguy hiểm (điện thoại), gán ID cố định qua từng frame bằng ByteTrack.',
    relatedModels: ['YOLOv11n-Cabin', 'YOLOv11n-Pose'],
  },
  {
    id: 'stage2',
    stepLabel: 'Tầng 2: Landmarks & Pose',
    title: '50 Facial Landmarks + 17 COCO Kpts',
    subtitle: 'Trích xuất điểm mốc mặt DMS & khung xương OMS',
    inputTensor: 'Face Crop [B, 3, 112, 112] | Body Crop [B, 3, 256, 192]',
    outputTensor: 'Face [B, 50, 3] (x, y, conf) | Pose [B, 17, 3] (x, y, v)',
    latencyTrt: '4.1 ms',
    description:
      'Trích xuất 50 điểm mốc khuôn mặt tài xế (6 điểm mắt EAR, 8 điểm môi MAR, chóp mũi PnP) và 17 khớp xương COCO cho từng hành khách kèm cờ che khuất v ∈ {0,1,2}.',
    relatedModels: ['PFLD-50-DMS', 'YOLOv11n-Pose'],
  },
  {
    id: 'stage3',
    stepLabel: 'Tầng 3: Phân Loại Hành Vi Kép',
    title: 'Hình Học EAR/MAR + ST-GCN / PoseC3D',
    subtitle: 'Kết hợp luật toán học & học sâu chuỗi thời gian T frames',
    inputTensor: 'Sequence [B, C=3, T=30, V=17, M=1]',
    outputTensor: 'Action Probabilities [B, 6] + Biometric States',
    latencyTrt: '1.6 ms',
    description:
      'Nhánh 1 tính toán công thức hình học tường minh (EAR, MAR, PERCLOS 60s, SolvePnP Yaw/Pitch/Roll). Nhánh 2 chạy mạng đồ thị không-thời gian ST-GCN và PoseC3D trên cửa sổ 30 frames để bắt hành vi dùng điện thoại, rời tay vô-lăng và bù che khuất kính mắt.',
    relatedModels: ['ST-GCN-Cabin', 'PoseC3D-Lite'],
  },
  {
    id: 'output',
    stepLabel: 'Đầu Ra',
    title: 'Cảnh Báo & Forensic Log',
    subtitle: 'WebSocket HUD Stream + Lưu bằng chứng vi phạm',
    inputTensor: 'Alert State + Telemetry JSON',
    outputTensor: 'Canvas HUD 60Hz + Forensic Clip (.MP4/.JSON)',
    latencyTrt: '0.4 ms',
    description:
      'Truyền thông số sinh trắc học thời gian thực qua WebSocket lên giao diện Canvas HUD và tự động cắt clip 5s quanh thời điểm vi phạm.',
    relatedModels: [],
  },
];

const MODEL_REGISTRY = [
  {
    name: 'YOLOv11n-Pose',
    task: 'OMS Occupant Detection & 17 COCO Keypoints',
    inputSize: '[1, 3, 640, 640]',
    params: '2.9M',
    flops: '7.4 GFLOPs',
    weights: 'yolov11n_pose_cabin (.pt / .onnx / .engine)',
    dataset: 'COCO-Pose + InCabin-OMS (OKS-AP: 74.8%)',
  },
  {
    name: 'PFLD-50-DMS',
    task: 'DMS 50 Facial Landmarks & 3D Head Pose Euler',
    inputSize: '[1, 3, 112, 112]',
    params: '1.2M',
    flops: '0.9 GFLOPs',
    weights: 'pfld_50pt_ir (.pt / .onnx / .engine)',
    dataset: '300W + WFLW-IR Night (NME: 3.14%)',
  },
  {
    name: 'ST-GCN-Cabin',
    task: 'Temporal Skeleton Action (Phone, Hands-off-wheel)',
    inputSize: '[1, 3, 30, 17, 1]',
    params: '1.8M',
    flops: '1.6 GFLOPs',
    weights: 'stgcn_cabin_30f (.pt / .onnx / .engine)',
    dataset: 'StateFarm + Custom IR Cabin (Top-1 Acc: 95.6%)',
  },
  {
    name: 'PoseC3D-Lite',
    task: 'Heatmap Temporal Occlusion Compensation (v=1)',
    inputSize: '[1, 17, 15, 56, 56]',
    params: '2.4M',
    flops: '3.2 GFLOPs',
    weights: 'posec3d_occ_fp16 (.onnx / .engine)',
    dataset: 'Sunglasses & Steering Occlusion Set (F1: 93.2%)',
  },
];

import { useCabinGuard } from '@/lib/cabinguard-context';

export default function PipelineModelInfoPage() {
  const { activeBackend, backendConnectionState, systemStatus } = useCabinGuard();
  // Default selected stage is Stage 3 as specified on Page 23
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
              Tài liệu kỹ thuật sống (Living Technical Spec): Bấm vào từng khối trong sơ đồ Pipeline để kiểm tra kích thước Tensor đầu vào/đầu ra và mô hình tương ứng.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#111827] border border-[#1F2937] text-xs font-mono">
              <span className={`w-2 h-2 rounded-full ${backendConnectionState === 'online' ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
              <span className="text-[#9CA3AF]">Engine Hoạt Động:</span>
              <span className="text-[#06B6D4] font-semibold">{systemStatus?.active_engine || activeBackend}</span>
              <span className="text-[#64748B]">·</span>
              <span className="text-emerald-400 font-semibold">{systemStatus?.device || 'CPU'}</span>
            </span>
          </div>
        </div>

        {/* Area 1: Interactive 3-Stage Pipeline Block Diagram */}
        <section
          aria-label="Sơ đồ luồng xử lý 3 tầng"
          className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 space-y-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold uppercase tracking-wider text-[#F9FAFB] flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-[#06B6D4]" />
              <span>Sơ Đồ Luồng Xử Lý 3 Tầng (Interactive 3-Stage Pipeline)</span>
            </h2>
            <span className="text-xs font-mono text-[#06B6D4]">
              Click vào từng khối để xem Tensor Shape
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
                      TRT: {node.latencyTrt}
                    </div>
                  </button>

                  {index < PIPELINE_NODES.length - 1 && (
                    <ArrowRight className="w-4 h-4 text-[#06B6D4] shrink-0 rotate-90 lg:rotate-0 my-1 lg:my-0" />
                  )}
                </div>
              );
            })}
          </div>

          {/* Selected Node Tensor Inspector Box */}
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
                <div className="text-[11px] text-[#9CA3AF]">Input Tensor Shape:</div>
                <div className="text-[#F9FAFB] font-bold mt-1">{selectedNode.inputTensor}</div>
              </div>
              <div className="bg-[#111827] border border-[#1F2937] rounded p-3">
                <div className="text-[11px] text-[#9CA3AF]">Output Tensor Shape:</div>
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
              <span>Bảng Thông Số Các Mô Hình AI Trong Hệ Thống (Model Registry)</span>
            </h2>
            <span className="text-xs font-mono text-[#9CA3AF]">
              Tổng cộng: 4 mô hình chuyên biệt
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-[#0B0F19] border-b border-[#1F2937] font-mono text-[#9CA3AF]">
                <tr>
                  <th className="py-3 px-4">Tên Mô Hình</th>
                  <th className="py-3 px-3">Tác Vụ Cụ Thể</th>
                  <th className="py-3 px-3">Kích Thước Input</th>
                  <th className="py-3 px-3">Params</th>
                  <th className="py-3 px-3">FLOPs</th>
                  <th className="py-3 px-3">Định Dạng Trọng Số</th>
                  <th className="py-3 px-4">Tập Dữ Liệu &amp; Độ Chính Xác</th>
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
                      <td className="py-3 px-3 text-[#F9FAFB] font-semibold">{model.params}</td>
                      <td className="py-3 px-3 text-[#10B981] font-semibold">{model.flops}</td>
                      <td className="py-3 px-3 text-[11px]">{model.weights}</td>
                      <td className="py-3 px-4 font-sans text-[#F9FAFB]">{model.dataset}</td>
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
                {/* Eye contour polygon */}
                <polygon
                  points="30,48 85,20 155,20 210,48 155,76 85,76"
                  fill="rgba(16, 185, 129, 0.1)"
                  stroke="#10B981"
                  strokeWidth="2"
                />
                {/* Horizontal & Vertical distance lines */}
                <line x1="30" y1="48" x2="210" y2="48" stroke="#06B6D4" strokeWidth="1.5" strokeDasharray="4 3" />
                <line x1="85" y1="20" x2="85" y2="76" stroke="#EF4444" strokeWidth="1.5" strokeDasharray="3 3" />
                <line x1="155" y1="20" x2="155" y2="76" stroke="#EF4444" strokeWidth="1.5" strokeDasharray="3 3" />
                {/* 6 Points p1..p6 */}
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
                • <strong className="text-[#F9FAFB]">MAR (Mouth Aspect Ratio):</strong> Tỷ số khoảng cách dọc môi trong chia cho chiều rộng khóe miệng (Ngáp khi MAR &gt; 0.60 duy trì &gt; 1.2s).
              </p>
              <p>
                • <strong className="text-[#F9FAFB]">PERCLOS (Cửa sổ 60s):</strong> Phần trăm số khung hình trong 60 giây mà mắt nhắm &gt;= 80% (EAR &lt; ngưỡng cá nhân). Báo động đỏ khi PERCLOS &gt; 15%.
              </p>
            </div>
          </div>

          {/* Card 2: Occlusion Handling & Fisheye Distortion */}
          <div className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 space-y-4">
            <div className="flex items-center gap-2 text-base font-semibold text-[#F9FAFB]">
              <EyeOff className="w-4 h-4 text-[#F59E0B]" />
              <h3>2. Xử Lý Đeo Kính &amp; Che Khuất (v=1)</h3>
            </div>

            <div className="space-y-3 text-xs text-[#9CA3AF] leading-relaxed">
              <div className="p-3 rounded bg-[#0B0F19] border border-[#1F2937] font-mono text-[#F59E0B]">
                COCO Visibility Flag: v=2 (Rõ) | v=1 (Bị che) | v=0 (Mất)
              </div>
              <p>
                • <strong className="text-[#F9FAFB]">Chống nhiễu điểm đơn bằng PoseC3D:</strong> Khi tài xế đeo kính râm hoặc vành vô-lăng che khuất cổ tay (<code className="font-mono text-[#F59E0B]">occluded=1</code>), hệ thống không dùng tọa độ điểm rời rạc mà xếp chồng 15 khung hình Heatmap 3D để suy luận hành vi.
              </p>
              <p>
                • <strong className="text-[#F9FAFB]">Hiệu chỉnh góc rộng Fisheye:</strong> Ma trận nội tại camera (Camera Intrinsics K &amp; Distortion D) được áp dụng trước bước SolvePnP giúp góc đầu Yaw/Pitch chính xác ngay cả khi lắp camera góc 160° ở cột A hoặc gương chiếu hậu.
              </p>
            </div>
          </div>

          {/* Card 3: Privacy-by-Design & Data Governance */}
          <div className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-5 space-y-4">
            <div className="flex items-center gap-2 text-base font-semibold text-[#F9FAFB]">
              <ShieldCheck className="w-4 h-4 text-[#10B981]" />
              <h3>3. Bảo Mật Dữ Liệu Khuôn Mặt (Privacy)</h3>
            </div>

            <div className="space-y-3 text-xs text-[#9CA3AF] leading-relaxed">
              <div className="p-3 rounded bg-[#0B0F19] border border-[#10B981]/40 font-mono text-[#10B981]">
                100% Edge In-Memory Processing · Zero Cloud Streaming
              </div>
              <p>
                • <strong className="text-[#F9FAFB]">Xử lý hoàn toàn tại biên (Edge AI):</strong> Toàn bộ luồng video từ camera buồng lái được giải mã và suy luận trực tiếp trong RAM/VRAM của thiết bị biên (Jetson Orin / RTX GPU), tuyệt đối không truyền video thô lên đám mây.
              </p>
              <p>
                • <strong className="text-[#F9FAFB]">Lưu trữ tối thiểu (Data Minimization):</strong> Hệ thống chỉ ghi lại vector tọa độ vô danh 50 điểm mặt + 17 điểm khớp và chỉ lưu Ring-Buffer 5 giây khi phát hiện vi phạm an toàn nghiêm trọng phục vụ tra cứu pháp y.
              </p>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
