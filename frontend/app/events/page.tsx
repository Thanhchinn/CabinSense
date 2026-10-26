'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  Search,
  Download,
  ShieldCheck,
  Eye,
  X,
  ArrowRight,
  FileSpreadsheet,
  FileJson,
} from 'lucide-react';
import { useCabinGuard } from '@/lib/cabinguard-context';
import {
  filterSafetyEvents,
  eventsToCSV,
  type SafetyEventRecord,
} from '@/lib/cabinguard-logic';
import CabinHudCanvas from '@/components/CabinHudCanvas';

export default function EventLogPage() {
  const { events } = useCabinGuard();

  const [searchQuery, setSearchQuery] = useState('');
  const [behaviorFilter, setBehaviorFilter] = useState('Tất cả');
  const [severityFilter, setSeverityFilter] = useState<'ALL' | 'DANGER' | 'WARN'>('ALL');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'Webcam Live' | 'Video Upload'>('ALL');
  const [lightboxEvent, setLightboxEvent] = useState<SafetyEventRecord | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const filteredEvents = filterSafetyEvents(events, {
    query: searchQuery,
    behavior: behaviorFilter,
    severity: severityFilter,
    source: sourceFilter,
  });

  const handleExport = (format: 'csv' | 'json') => {
    const content =
      format === 'csv'
        ? eventsToCSV(filteredEvents)
        : JSON.stringify(filteredEvents, null, 2);
    const blob = new Blob([content], {
      type: format === 'csv' ? 'text/csv;charset=utf-8;' : 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cabinguard_events_20261025.${format}`;
    a.click();
    URL.revokeObjectURL(url);
    setExportNotice(`Đã tải xuống báo cáo cabinguard_events_20261025.${format} (${filteredEvents.length} bản ghi)`);
    setTimeout(() => setExportNotice(null), 3500);
  };

  return (
    <main className="flex-1 bg-[#0B0F19] py-6 px-4 sm:px-6 lg:px-8">
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Heading */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h1 className="text-2xl font-bold text-[#F9FAFB]">
              Nhật Ký Sự Kiện Vi Phạm &amp; Thống Kê An Toàn
            </h1>
            <p className="text-sm text-[#9CA3AF]">
              Lưu trữ toàn bộ bằng chứng mất an toàn từ Webcam Live và Video tải lên, hỗ trợ tra cứu pháp y và xuất báo cáo CSV/JSON.
            </p>
          </div>
          {exportNotice && (
            <div className="px-3 py-1.5 rounded bg-[#10B981]/15 border border-[#10B981]/50 text-xs font-mono text-[#10B981]">
              {exportNotice}
            </div>
          )}
        </div>

        {/* Top Row: 4 KPI Summary Cards */}
        <section aria-label="Thống kê KPI an toàn" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-4 space-y-1">
            <div className="text-xs font-medium text-[#9CA3AF]">Tổng số sự kiện ghi nhận</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-[#F9FAFB]">
              28 sự kiện
            </div>
            <div className="text-xs font-mono text-[#64748B]">Cập nhật phiên 25/10/2026</div>
          </div>

          <div className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-4 space-y-1">
            <div className="text-xs font-medium text-[#9CA3AF]">Sự kiện Nguy hiểm (Đỏ)</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-[#EF4444]">
              4 lần
            </div>
            <div className="text-xs text-[#9CA3AF]">Buồn ngủ / Dùng điện thoại</div>
          </div>

          <div className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-4 space-y-1">
            <div className="text-xs font-medium text-[#9CA3AF]">Sự kiện Chú ý (Cam)</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-[#F59E0B]">
              19 lần
            </div>
            <div className="text-xs text-[#9CA3AF]">Ngáp / Quay đầu / Dây đai</div>
          </div>

          <div className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-4 space-y-1">
            <div className="text-xs font-medium text-[#9CA3AF]">Điểm An Toàn Hành Trình</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-[#10B981]">
              86/100 - Tốt
            </div>
            <div className="text-xs text-[#9CA3AF]">Chuẩn đánh giá Euro NCAP</div>
          </div>
        </section>

        {/* Filter Bar (52px height) */}
        <section
          aria-label="Bộ lọc và xuất dữ liệu"
          className="bg-[#111827] border border-[#1F2937] rounded-[8px] p-3 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            {/* Search by ID */}
            <div className="relative">
              <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                aria-label="Tìm kiếm theo mã sự kiện"
                type="text"
                placeholder="Tìm mã SK (#EVT-0892)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-9 pl-9 pr-3 w-48 sm:w-56 rounded-[4px] bg-[#0B0F19] border border-[#334155] focus:border-[#06B6D4] text-xs font-mono text-[#F9FAFB] outline-none"
              />
            </div>

            {/* Behavior Dropdown */}
            <select
              aria-label="Lọc theo loại hành vi"
              value={behaviorFilter}
              onChange={(e) => setBehaviorFilter(e.target.value)}
              className="h-9 px-3 rounded-[4px] bg-[#0B0F19] border border-[#334155] focus:border-[#06B6D4] text-xs text-[#F9FAFB] outline-none"
            >
              <option value="Tất cả">Loại hành vi: Tất cả</option>
              <option value="Vi giấc ngủ">Vi giấc ngủ</option>
              <option value="Buồn ngủ">Buồn ngủ</option>
              <option value="Ngáp">Ngáp</option>
              <option value="Rời mắt khỏi đường">Rời mắt khỏi đường</option>
              <option value="Dùng điện thoại">Dùng điện thoại</option>
              <option value="Không cài dây an toàn">Không cài dây an toàn</option>
            </select>

            {/* Severity Filter Segmented Buttons */}
            <div className="flex items-center p-1 rounded-[4px] bg-[#0B0F19] border border-[#1F2937]">
              {(
                [
                  { id: 'ALL', label: 'Tất cả' },
                  { id: 'DANGER', label: 'Nguy hiểm [Đỏ]' },
                  { id: 'WARN', label: 'Chú ý [Cam]' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSeverityFilter(item.id)}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                    severityFilter === item.id
                      ? item.id === 'DANGER'
                        ? 'bg-[#EF4444]/20 text-[#EF4444] border border-[#EF4444]/50'
                        : item.id === 'WARN'
                        ? 'bg-[#F59E0B]/20 text-[#F59E0B] border border-[#F59E0B]/50'
                        : 'bg-[#1E293B] text-[#06B6D4]'
                      : 'text-[#9CA3AF] hover:text-[#F9FAFB]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* Source Filter */}
            <select
              aria-label="Lọc theo nguồn dữ liệu"
              value={sourceFilter}
              onChange={(e) =>
                setSourceFilter(e.target.value as 'ALL' | 'Webcam Live' | 'Video Upload')
              }
              className="h-9 px-3 rounded-[4px] bg-[#0B0F19] border border-[#334155] text-xs text-[#F9FAFB] outline-none"
            >
              <option value="ALL">Nguồn: Tất cả</option>
              <option value="Webcam Live">Webcam Live</option>
              <option value="Video Upload">Video Upload</option>
            </select>
          </div>

          {/* Right: Export CSV & JSON Buttons */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleExport('csv')}
              className="h-9 px-3 rounded-[6px] bg-[#1E293B] hover:bg-[#1E293B]/80 text-[#F9FAFB] border border-[#334155] text-xs font-mono flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#10B981]" />
              <span>Xuất CSV</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('json')}
              className="h-9 px-3 rounded-[6px] bg-[#06B6D4] hover:bg-[#06B6D4]/90 text-[#0B0F19] font-semibold text-xs font-mono flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <FileJson className="w-3.5 h-3.5" />
              <span>Xuất JSON</span>
            </button>
          </div>
        </section>

        {/* Main Data Table (8 Columns) */}
        <section className="bg-[#111827] border border-[#1F2937] rounded-[8px] overflow-hidden">
          {filteredEvents.length === 0 ? (
            <div className="py-16 px-4 text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-[#10B981]/15 border border-[#10B981]/40 flex items-center justify-center text-[#10B981] mx-auto">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <p className="text-sm font-medium text-[#F9FAFB]">
                Không ghi nhận vi phạm an toàn nào trong khoảng thời gian này.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setBehaviorFilter('Tất cả');
                  setSeverityFilter('ALL');
                  setSourceFilter('ALL');
                }}
                className="h-8 px-3 rounded bg-[#1E293B] text-xs text-[#06B6D4] hover:underline"
              >
                Xóa bộ lọc
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead className="bg-[#0B0F19] border-b border-[#1F2937] text-xs font-mono text-[#9CA3AF]">
                  <tr>
                    <th className="py-3 px-4">Mã SK</th>
                    <th className="py-3 px-3">Thời điểm</th>
                    <th className="py-3 px-3">Ảnh Thumbnail</th>
                    <th className="py-3 px-3">Loại hành vi</th>
                    <th className="py-3 px-3">Mức độ</th>
                    <th className="py-3 px-3">Thông số kỹ thuật lúc xảy ra</th>
                    <th className="py-3 px-3">Thời lượng</th>
                    <th className="py-3 px-4 text-right">Hành động</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1F2937]">
                  {filteredEvents.map((ev) => (
                    <tr
                      key={ev.id}
                      className="hover:bg-[#1E293B]/60 transition-colors"
                    >
                      <td className="py-3 px-4 font-mono tabular-nums font-semibold text-[#06B6D4] whitespace-nowrap">
                        <Link href={`/events/${ev.id}`} className="hover:underline">
                          #{ev.id}
                        </Link>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-xs text-[#9CA3AF] whitespace-nowrap">
                        <div>{ev.timestamp}</div>
                        <div className="text-[11px] text-[#64748B]">{ev.dateStr}</div>
                      </td>
                      <td className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => setLightboxEvent(ev)}
                          aria-label={`Phóng to ảnh sự kiện ${ev.id}`}
                          className="group relative w-24 h-14 rounded bg-[#0B0F19] border border-[#334155] hover:border-[#06B6D4] overflow-hidden flex items-center justify-center"
                        >
                          {/* Mini SVG landmark preview thumbnail */}
                          <svg viewBox="0 0 96 56" className="w-full h-full">
                            <rect width="96" height="56" fill="#0B0F19" />
                            <ellipse cx="48" cy="28" rx="14" ry="18" fill="#1E293B" stroke="#475569" strokeWidth="1.2" />
                            <polygon
                              points="38,24 41,22 44,24 41,26"
                              fill="none"
                              stroke={ev.severity === 'DANGER' ? '#EF4444' : '#10B981'}
                              strokeWidth="1.5"
                            />
                            <polygon
                              points="52,24 55,22 58,24 55,26"
                              fill="none"
                              stroke={ev.severity === 'DANGER' ? '#EF4444' : '#10B981'}
                              strokeWidth="1.5"
                            />
                            <ellipse
                              cx="48"
                              cy="35"
                              rx="5"
                              ry={ev.behavior === 'Ngáp' ? 4 : 1.5}
                              fill="none"
                              stroke={ev.behavior === 'Ngáp' ? '#F59E0B' : '#10B981'}
                              strokeWidth="1.2"
                            />
                          </svg>
                          <span className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center text-[10px] font-mono text-[#F9FAFB] transition-opacity">
                            <Eye className="w-3.5 h-3.5 mr-1" /> Zoom
                          </span>
                        </button>
                      </td>
                      <td className="py-3 px-3 font-medium text-[#F9FAFB]">
                        <div>{ev.behavior}</div>
                        <div className="text-xs text-[#64748B] font-mono">
                          {ev.source} · {ev.backend}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded text-xs font-mono font-semibold ${
                            ev.severity === 'DANGER'
                              ? 'bg-[#EF4444]/20 text-[#EF4444] border border-[#EF4444]/40'
                              : 'bg-[#F59E0B]/20 text-[#F59E0B] border border-[#F59E0B]/40'
                          }`}
                        >
                          {ev.severity === 'DANGER' ? 'NGUY HIỂM (ĐỎ)' : 'CHÚ Ý (CAM)'}
                        </span>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-xs text-[#F9FAFB]">
                        <div>{ev.metricsSummary}</div>
                        <div className="text-[11px] text-[#9CA3AF]">
                          Yaw: {ev.yaw}° | Pitch: {ev.pitch}°
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-xs text-[#F9FAFB] whitespace-nowrap">
                        {ev.durationSec.toFixed(1)}s
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <Link
                          href={`/events/${ev.id}`}
                          className="h-8 px-3 rounded-[4px] bg-[#1E293B] hover:bg-[#06B6D4] text-[#06B6D4] hover:text-[#0B0F19] font-semibold text-xs inline-flex items-center gap-1 transition-colors"
                        >
                          <span>Xem Chi Tiết</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Lightbox Modal when clicking Thumbnail */}
      {lightboxEvent && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="lightbox-title"
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
        >
          <div className="bg-[#1E293B] border border-[#334155] rounded-[8px] max-w-3xl w-full p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-[#334155] pb-3">
              <div>
                <h2 id="lightbox-title" className="text-base font-bold text-[#F9FAFB]">
                  Ảnh Chụp Landmark Lúc Vi Phạm — #{lightboxEvent.id} ({lightboxEvent.behavior})
                </h2>
                <p className="text-xs font-mono text-[#9CA3AF]">
                  {lightboxEvent.dateStr} {lightboxEvent.timestamp} · {lightboxEvent.metricsSummary}
                </p>
              </div>
              <button
                type="button"
                aria-label="Đóng phóng to ảnh"
                onClick={() => setLightboxEvent(null)}
                className="p-1.5 rounded bg-[#111827] text-[#9CA3AF] hover:text-[#F9FAFB]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <CabinHudCanvas
              scenario={lightboxEvent.scenarioType}
              severity={lightboxEvent.severity}
              ear={lightboxEvent.ear}
              mar={lightboxEvent.mar}
              perclos={lightboxEvent.perclos}
              yaw={lightboxEvent.yaw}
              pitch={lightboxEvent.pitch}
              roll={lightboxEvent.roll}
              fps={58.4}
              detMs={4.2}
              kptMs={6.8}
              stgcnMs={3.1}
            />

            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setLightboxEvent(null)}
                className="h-9 px-4 rounded bg-[#111827] text-xs text-[#F9FAFB]"
              >
                Đóng Lightbox
              </button>
              <Link
                href={`/events/${lightboxEvent.id}`}
                className="h-9 px-4 rounded bg-[#06B6D4] text-[#0B0F19] font-semibold text-xs flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Mở Hồ Sơ Pháp Y &amp; Đồ Thị Chuỗi Thời Gian</span>
              </Link>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
