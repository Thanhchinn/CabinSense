'use client';

import React, { useState } from 'react';
import {
  Sliders,
  Users,
  Cpu,
  Volume2,
  Save,
  RotateCcw,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { useCabinGuard } from '@/lib/cabinguard-context';
import {
  DEFAULT_SETTINGS,
  EURO_NCAP_RECOMMENDED,
  validateSettingsWarnings,
  type SystemSettings,
  type BackendEngine,
} from '@/lib/cabinguard-logic';

type ConfigCategory = 'dms' | 'oms' | 'model' | 'display';

const CATEGORIES: { id: ConfigCategory; label: string; icon: React.ElementType }[] = [
  { id: 'dms', label: '1. Ngưỡng Cảnh Báo Tài Xế (DMS)', icon: Sliders },
  { id: 'oms', label: '2. Cấu Hình Khoang Lái (OMS)', icon: Users },
  { id: 'model', label: '3. Tham Số Mô Hình AI (Conf/IoU)', icon: Cpu },
  { id: 'display', label: '4. Giao Diện & Âm Thanh Cảnh Báo', icon: Volume2 },
];

export default function SettingsPage() {
  const { settings, updateSettings, resetSettings } = useCabinGuard();
  const [draft, setDraft] = useState<SystemSettings>(settings);
  const [activeCategory, setActiveCategory] = useState<ConfigCategory>('dms');
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const isDirty = JSON.stringify(draft) !== JSON.stringify(settings);
  const validationWarnings = validateSettingsWarnings(draft);

  const handleFieldChange = <K extends keyof SystemSettings>(
    key: K,
    value: SystemSettings[K]
  ) => {
    setSaveMessage(null);
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleSave = () => {
    updateSettings(draft);
    setSaveMessage('Đã lưu cấu hình thành công và áp dụng nóng vào luồng giám sát!');
    setTimeout(() => setSaveMessage(null), 3500);
  };

  const handleRestoreDefaults = () => {
    setDraft(DEFAULT_SETTINGS);
    resetSettings();
    setSaveMessage('Đã khôi phục toàn bộ ngưỡng về chuẩn Euro NCAP / FHWA mặc định.');
    setTimeout(() => setSaveMessage(null), 3500);
  };

  return (
    <main className="flex-1 bg-[#0B0F19] py-6 px-4 sm:px-6 lg:px-8">
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-[#F9FAFB]">
              Cấu Hình Ngưỡng Cảnh Báo &amp; Siêu Tham Số Hệ Thống
            </h1>
            <p className="text-sm text-[#9CA3AF]">
              Tinh chỉnh trực tiếp ngưỡng EAR, PERCLOS, MAR, góc quay đầu 3D và độ tự tin YOLOv11-Pose mà không cần khởi động lại Backend.
            </p>
          </div>

          {isDirty && (
            <div
              data-testid="dirty-state-badge"
              className="px-3 py-1.5 rounded-[6px] bg-[#F59E0B]/20 border border-[#F59E0B] text-xs font-mono text-[#F59E0B] flex items-center gap-2 self-start sm:self-auto"
            >
              <AlertTriangle className="w-4 h-4" />
              <span>Có thay đổi chưa lưu</span>
            </div>
          )}
        </div>

        {/* 3-Column Layout: 25% Left Category Nav - 50% Center Sliders - 25% Right Euro NCAP Summary */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column (3/12 = 25%): 4 Config Categories */}
          <nav
            aria-label="Phân nhóm cấu hình"
            className="lg:col-span-3 bg-[#111827] border border-[#1F2937] rounded-xl p-3 flex lg:flex-col gap-1.5 overflow-x-auto shadow-xs"
          >
            {CATEGORIES.map((cat) => {
              const Icon = cat.icon;
              const active = activeCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategory(cat.id)}
                  className={`px-3.5 py-3 rounded-lg text-left text-xs sm:text-sm font-medium flex items-center gap-2.5 transition-all whitespace-nowrap lg:whitespace-normal ${
                    active
                      ? 'bg-[#1E293B] text-[#06B6D4] font-semibold ring-1 ring-[#06B6D4]/30'
                      : 'text-[#9CA3AF] hover:text-[#F9FAFB] hover:bg-[#1E293B]/50'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{cat.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Center Column (6/12 = 50%): Interactive Sliders + Monospace Inputs */}
          <div className="lg:col-span-6 bg-[#111827] border border-[#1F2937] rounded-xl p-6 space-y-5 shadow-xs">
            {activeCategory === 'dms' && (
              <div className="space-y-5">
                <h2 className="text-base font-semibold uppercase tracking-wider text-[#F9FAFB] border-b border-[#1F2937] pb-2.5">
                  Ngưỡng Cảnh Báo Tài Xế (DMS)
                </h2>

                {/* 1. EAR Threshold Slider */}
                <div className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <label htmlFor="ear-slider" className="text-sm font-semibold text-[#F9FAFB]">
                        Ngưỡng nhắm mắt EAR (Eye Aspect Ratio)
                      </label>
                      <p className="text-xs text-[#9CA3AF]">
                        Dải cho phép: 0.15 – 0.32 (Mắt nhắm khi EAR &lt; ngưỡng)
                      </p>
                    </div>
                    <input
                      aria-label="Số ngưỡng nhắm mắt EAR"
                      type="number"
                      step="0.01"
                      min="0.15"
                      max="0.32"
                      value={draft.earThreshold}
                      onChange={(e) =>
                        handleFieldChange('earThreshold', Number(e.target.value))
                      }
                      className="w-20 h-9 px-2.5 rounded-[4px] bg-[#111827] border border-[#334155] focus:border-[#06B6D4] text-right font-mono tabular-nums text-sm text-[#06B6D4] font-bold outline-none"
                    />
                  </div>
                  <input
                    id="ear-slider"
                    type="range"
                    min="0.15"
                    max="0.32"
                    step="0.01"
                    value={draft.earThreshold}
                    onChange={(e) =>
                      handleFieldChange('earThreshold', Number(e.target.value))
                    }
                    className="w-full accent-[#06B6D4] cursor-pointer"
                  />
                  {(draft.earThreshold > 0.30 || draft.earThreshold < 0.16) && (
                    <p className="text-xs text-[#F59E0B] flex items-center gap-1.5 pt-1">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {draft.earThreshold > 0.30
                          ? 'Lưu ý: Ngưỡng EAR > 0.30 có thể gây báo động giả khi chớp mắt bình thường.'
                          : 'Lưu ý: Ngưỡng EAR < 0.16 quá thấp, có thể bỏ sót trạng thái nhắm mắt.'}
                      </span>
                    </p>
                  )}
                </div>

                {/* 2. Microsleep Duration */}
                <div className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <label htmlFor="microsleep-slider" className="text-sm font-semibold text-[#F9FAFB]">
                        Thời gian nhắm mắt liên tục báo động (Vi giấc ngủ)
                      </label>
                      <p className="text-xs text-[#9CA3AF]">Dải cho phép: 0.5s – 3.0s (Đơn vị: giây)</p>
                    </div>
                    <input
                      aria-label="Số thời gian vi giấc ngủ"
                      type="number"
                      step="0.1"
                      min="0.5"
                      max="3.0"
                      value={draft.microsleepDuration}
                      onChange={(e) =>
                        handleFieldChange('microsleepDuration', Number(e.target.value))
                      }
                      className="w-20 h-9 px-2.5 rounded-[4px] bg-[#111827] border border-[#334155] focus:border-[#06B6D4] text-right font-mono tabular-nums text-sm text-[#06B6D4] font-bold outline-none"
                    />
                  </div>
                  <input
                    id="microsleep-slider"
                    type="range"
                    min="0.5"
                    max="3.0"
                    step="0.1"
                    value={draft.microsleepDuration}
                    onChange={(e) =>
                      handleFieldChange('microsleepDuration', Number(e.target.value))
                    }
                    className="w-full accent-[#06B6D4] cursor-pointer"
                  />
                </div>

                {/* 3. PERCLOS Threshold */}
                <div className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <label htmlFor="perclos-slider" className="text-sm font-semibold text-[#F9FAFB]">
                        Ngưỡng buồn ngủ PERCLOS (Cửa sổ trượt 60s)
                      </label>
                      <p className="text-xs text-[#9CA3AF]">
                        Chuẩn: tỷ lệ mắt nhắm &gt;= 80% trong 60 giây (10% – 30%)
                      </p>
                    </div>
                    <input
                      aria-label="Số ngưỡng PERCLOS"
                      type="number"
                      step="0.5"
                      min="10"
                      max="30"
                      value={draft.perclosThreshold}
                      onChange={(e) =>
                        handleFieldChange('perclosThreshold', Number(e.target.value))
                      }
                      className="w-20 h-9 px-2.5 rounded-[4px] bg-[#111827] border border-[#334155] focus:border-[#06B6D4] text-right font-mono tabular-nums text-sm text-[#06B6D4] font-bold outline-none"
                    />
                  </div>
                  <input
                    id="perclos-slider"
                    type="range"
                    min="10"
                    max="30"
                    step="0.5"
                    value={draft.perclosThreshold}
                    onChange={(e) =>
                      handleFieldChange('perclosThreshold', Number(e.target.value))
                    }
                    className="w-full accent-[#06B6D4] cursor-pointer"
                  />
                </div>

                {/* 4. MAR Yawn Threshold */}
                <div className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <label htmlFor="mar-slider" className="text-sm font-semibold text-[#F9FAFB]">
                        Ngưỡng mở miệng ngáp (MAR)
                      </label>
                      <p className="text-xs text-[#9CA3AF]">
                        Thời gian duy trì: {draft.yawnDuration.toFixed(1)} giây (Dải MAR: 0.40 – 0.85)
                      </p>
                    </div>
                    <input
                      aria-label="Số ngưỡng MAR"
                      type="number"
                      step="0.02"
                      min="0.40"
                      max="0.85"
                      value={draft.marThreshold}
                      onChange={(e) =>
                        handleFieldChange('marThreshold', Number(e.target.value))
                      }
                      className="w-20 h-9 px-2.5 rounded-[4px] bg-[#111827] border border-[#334155] focus:border-[#06B6D4] text-right font-mono tabular-nums text-sm text-[#06B6D4] font-bold outline-none"
                    />
                  </div>
                  <input
                    id="mar-slider"
                    type="range"
                    min="0.40"
                    max="0.85"
                    step="0.02"
                    value={draft.marThreshold}
                    onChange={(e) =>
                      handleFieldChange('marThreshold', Number(e.target.value))
                    }
                    className="w-full accent-[#06B6D4] cursor-pointer"
                  />
                </div>

                {/* 5. Head Pose Limit (Yaw) */}
                <div className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <label htmlFor="yaw-slider" className="text-sm font-semibold text-[#F9FAFB]">
                        Góc quay đầu tối đa (±Yaw độ)
                      </label>
                      <p className="text-xs text-[#9CA3AF]">
                        Pitch giới hạn: {draft.pitchLimit}° | Thời gian trễ: {draft.headPoseDelay}s
                      </p>
                    </div>
                    <input
                      aria-label="Số góc quay đầu tối đa Yaw"
                      type="number"
                      step="1"
                      min="15"
                      max="50"
                      value={draft.yawLimit}
                      onChange={(e) =>
                        handleFieldChange('yawLimit', Number(e.target.value))
                      }
                      className="w-20 h-9 px-2.5 rounded-[4px] bg-[#111827] border border-[#334155] focus:border-[#06B6D4] text-right font-mono tabular-nums text-sm text-[#06B6D4] font-bold outline-none"
                    />
                  </div>
                  <input
                    id="yaw-slider"
                    type="range"
                    min="15"
                    max="50"
                    step="1"
                    value={draft.yawLimit}
                    onChange={(e) =>
                      handleFieldChange('yawLimit', Number(e.target.value))
                    }
                    className="w-full accent-[#06B6D4] cursor-pointer"
                  />
                </div>
              </div>
            )}

            {activeCategory === 'oms' && (
              <div className="space-y-5">
                <h2 className="text-base font-semibold uppercase tracking-wider text-[#F9FAFB] border-b border-[#1F2937] pb-2.5">
                  Cấu Hình Khoang Lái (OMS) &amp; Dây Đai An Toàn
                </h2>

                <div className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <label htmlFor="box-conf-slider" className="text-sm font-semibold text-[#F9FAFB]">
                        Ngưỡng nhận diện người (Person Box Confidence)
                      </label>
                      <p className="text-xs text-[#9CA3AF]">YOLOv11n Detection (0.25 – 0.85)</p>
                    </div>
                    <input
                      type="number"
                      step="0.05"
                      min="0.25"
                      max="0.85"
                      value={draft.boxConfidence}
                      onChange={(e) => handleFieldChange('boxConfidence', Number(e.target.value))}
                      className="w-20 h-9 px-2.5 rounded-[4px] bg-[#111827] border border-[#334155] text-right font-mono text-sm text-[#06B6D4] font-bold"
                    />
                  </div>
                  <input
                    id="box-conf-slider"
                    type="range"
                    min="0.25"
                    max="0.85"
                    step="0.05"
                    value={draft.boxConfidence}
                    onChange={(e) => handleFieldChange('boxConfidence', Number(e.target.value))}
                    className="w-full accent-[#06B6D4]"
                  />
                </div>

                <div className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <label htmlFor="kpt-conf-slider" className="text-sm font-semibold text-[#F9FAFB]">
                        Ngưỡng tin cậy khớp xương (COCO-17 Keypoint Confidence)
                      </label>
                      <p className="text-xs text-[#9CA3AF]">Điểm thấp hơn ngưỡng được đánh dấu occluded=1</p>
                    </div>
                    <input
                      type="number"
                      step="0.05"
                      min="0.15"
                      max="0.75"
                      value={draft.kptConfidence}
                      onChange={(e) => handleFieldChange('kptConfidence', Number(e.target.value))}
                      className="w-20 h-9 px-2.5 rounded-[4px] bg-[#111827] border border-[#334155] text-right font-mono text-sm text-[#06B6D4] font-bold"
                    />
                  </div>
                  <input
                    id="kpt-conf-slider"
                    type="range"
                    min="0.15"
                    max="0.75"
                    step="0.05"
                    value={draft.kptConfidence}
                    onChange={(e) => handleFieldChange('kptConfidence', Number(e.target.value))}
                    className="w-full accent-[#06B6D4]"
                  />
                </div>

                <div className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-4 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-semibold text-[#F9FAFB]">
                      Cảnh báo quên cài dây an toàn (Seatbelt Alert)
                    </div>
                    <p className="text-xs text-[#9CA3AF]">
                      Kiểm tra vector dây đai chéo qua khớp vai - hông cho từng ghế có người
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.seatbeltAlert}
                    onChange={(e) => handleFieldChange('seatbeltAlert', e.target.checked)}
                    className="w-5 h-5 accent-[#06B6D4]"
                  />
                </div>
              </div>
            )}

            {activeCategory === 'model' && (
              <div className="space-y-5">
                <h2 className="text-base font-semibold uppercase tracking-wider text-[#F9FAFB] border-b border-[#1F2937] pb-2.5">
                  Mô Hình &amp; Phần Cứng Suy Luận (Edge Runtime)
                </h2>

                <div className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-4 space-y-2">
                  <label className="block text-sm font-semibold text-[#F9FAFB]">
                    Backend Suy Luận Mặc Định
                  </label>
                  <select
                    value={draft.defaultBackend}
                    onChange={(e) =>
                      handleFieldChange('defaultBackend', e.target.value as BackendEngine)
                    }
                    className="w-full h-9 px-3 rounded-[4px] bg-[#111827] border border-[#334155] text-sm font-mono text-[#F9FAFB]"
                  >
                    <option value="TensorRT FP16">TensorRT FP16 (Khuyến nghị - 94.6 FPS)</option>
                    <option value="ONNX Runtime">ONNX Runtime CUDA (52.1 FPS)</option>
                    <option value="PyTorch FP32">PyTorch FP32 (28.4 FPS)</option>
                  </select>
                </div>

                <div className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-4 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-semibold text-[#F9FAFB]">
                      Bù che khuất kính mắt &amp; vô-lăng (PoseC3D Heatmap)
                    </div>
                    <p className="text-xs text-[#9CA3AF]">
                      Dùng chuỗi thời gian 15 frames để nội suy điểm mốc khi occluded=1
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.enableOcclusionCompensation}
                    onChange={(e) =>
                      handleFieldChange('enableOcclusionCompensation', e.target.checked)
                    }
                    className="w-5 h-5 accent-[#06B6D4]"
                  />
                </div>
              </div>
            )}

            {activeCategory === 'display' && (
              <div className="space-y-4">
                <h2 className="text-base font-semibold uppercase tracking-wider text-[#F9FAFB] border-b border-[#1F2937] pb-2.5">
                  Hiển Thị Lớp Phủ HUD &amp; Âm Thanh
                </h2>

                {[
                  {
                    key: 'show50FaceLandmarks' as const,
                    title: 'Hiển thị lưới 50 điểm mặt (EAR/MAR)',
                    desc: 'Vẽ 6 điểm viền mắt + 8 điểm viền môi trên luồng video',
                  },
                  {
                    key: 'show17OmsKeypoints' as const,
                    title: 'Hiển thị khung xương 17 điểm COCO (OMS)',
                    desc: 'Vẽ bộ xương hành khách và Bounding Box từng ghế',
                  },
                  {
                    key: 'show3DHeadAxes' as const,
                    title: 'Hiển thị 3 mũi tên trục góc đầu 3D (Yaw/Pitch/Roll)',
                    desc: 'Vẽ hệ trục tọa độ xuất phát từ chóp mũi tài xế',
                  },
                  {
                    key: 'enableAudioAlert' as const,
                    title: 'Phát âm thanh còi báo động khi vi phạm',
                    desc: 'Phát 1 tiếng bíp khi Chú ý (Cam) và báo động liên tục khi Nguy hiểm (Đỏ)',
                  },
                ].map((item) => (
                  <label
                    key={item.key}
                    className="bg-[#0B0F19] border border-[#1F2937] rounded-[6px] p-4 flex items-center justify-between cursor-pointer"
                  >
                    <div>
                      <div className="text-sm font-semibold text-[#F9FAFB]">{item.title}</div>
                      <p className="text-xs text-[#9CA3AF]">{item.desc}</p>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft[item.key]}
                      onChange={(e) => handleFieldChange(item.key, e.target.checked)}
                      className="w-5 h-5 accent-[#06B6D4]"
                    />
                  </label>
                ))}
              </div>
            )}
          </div>

          {/* Right Column (3/12 = 25%): Euro NCAP Comparison Card & Save/Reset */}
          <div className="lg:col-span-3 bg-[#111827] border border-[#1F2937] rounded-xl p-5 space-y-4 shadow-xs">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#9CA3AF] border-b border-[#1F2937] pb-2.5">
              Đối Chiếu Chuẩn Euro NCAP
            </h2>

            <table className="w-full text-xs font-mono tabular-nums border-collapse">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-[#1F2937]">
                  <th className="py-2 text-left font-sans">Tham số</th>
                  <th className="py-2 text-right">Đang chọn</th>
                  <th className="py-2 text-right">Chuẩn</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1F2937]/70">
                <tr>
                  <td className="py-2.5 font-sans text-[#9CA3AF]">EAR nhắm</td>
                  <td className="py-2.5 text-right text-[#06B6D4] font-bold">
                    {draft.earThreshold.toFixed(2)}
                  </td>
                  <td className="py-2.5 text-right text-[#F9FAFB]">
                    {EURO_NCAP_RECOMMENDED.earThreshold?.toFixed(2)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 font-sans text-[#9CA3AF]">Vi giấc ngủ</td>
                  <td className="py-2.5 text-right text-[#06B6D4] font-bold">
                    {draft.microsleepDuration.toFixed(1)}s
                  </td>
                  <td className="py-2.5 text-right text-[#F9FAFB]">1.5s</td>
                </tr>
                <tr>
                  <td className="py-2.5 font-sans text-[#9CA3AF]">PERCLOS</td>
                  <td className="py-2.5 text-right text-[#06B6D4] font-bold">
                    {draft.perclosThreshold.toFixed(1)}%
                  </td>
                  <td className="py-2.5 text-right text-[#F9FAFB]">15.0%</td>
                </tr>
                <tr>
                  <td className="py-2.5 font-sans text-[#9CA3AF]">MAR ngáp</td>
                  <td className="py-2.5 text-right text-[#06B6D4] font-bold">
                    {draft.marThreshold.toFixed(2)}
                  </td>
                  <td className="py-2.5 text-right text-[#F9FAFB]">0.60</td>
                </tr>
                <tr>
                  <td className="py-2.5 font-sans text-[#9CA3AF]">Góc Yaw</td>
                  <td className="py-2.5 text-right text-[#06B6D4] font-bold">
                    ±{draft.yawLimit}°
                  </td>
                  <td className="py-2.5 text-right text-[#F9FAFB]">±30°</td>
                </tr>
                <tr>
                  <td className="py-2.5 font-sans text-[#9CA3AF]">Box Conf</td>
                  <td className="py-2.5 text-right text-[#06B6D4] font-bold">
                    {draft.boxConfidence.toFixed(2)}
                  </td>
                  <td className="py-2.5 text-right text-[#F9FAFB]">0.50</td>
                </tr>
              </tbody>
            </table>

            {validationWarnings.length > 0 && (
              <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-400 space-y-1">
                {validationWarnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </div>
            )}

            {saveMessage && (
              <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-400 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                <span>{saveMessage}</span>
              </div>
            )}

            <div className="space-y-2.5 pt-2">
              <button
                type="button"
                onClick={handleSave}
                className={`w-full h-10 px-4 rounded-lg font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-xs ${
                  isDirty
                    ? 'bg-[#06B6D4] hover:bg-[#06B6D4]/90 text-[#0B0F19]'
                    : 'bg-[#06B6D4]/40 text-[#0B0F19] hover:bg-[#06B6D4]/70'
                }`}
              >
                <Save className="w-4 h-4" />
                <span>Lưu Cấu Hình</span>
              </button>

              <button
                type="button"
                onClick={handleRestoreDefaults}
                className="w-full h-9 px-4 rounded-lg bg-[#0B0F19] hover:bg-[#1E293B] text-[#9CA3AF] hover:text-[#F9FAFB] border border-[#334155] font-medium text-xs flex items-center justify-center gap-2 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Khôi Phục Mặc Định</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
