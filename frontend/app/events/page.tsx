'use client';

import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import {
  Search,
  ShieldCheck,
  Eye,
  X,
  ArrowRight,
  FileSpreadsheet,
  FileJson,
  RotateCcw,
  AlertTriangle,
  SlidersHorizontal,
  ChevronRight,
  Download,
} from 'lucide-react';
import { useCabinGuard } from '@/lib/cabinguard-context';
import { apiClient } from '@/lib/api-client';
import {
  filterSafetyEvents,
  eventsToCSV,
  type SafetyEventRecord,
  type SimulationScenario,
} from '@/lib/cabinguard-logic';
import CabinHudCanvas from '@/components/CabinHudCanvas';

// Sub-component: Skeleton Loading State (5 rows)
function EventTableSkeleton() {
  return (
    <div className="p-4 space-y-3 animate-pulse" role="status" aria-label="Đang tải dữ liệu">
      {[1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="h-14 bg-[#1E293B]/40 rounded-lg flex items-center justify-between px-4">
          <div className="flex items-center gap-3">
            <div className="h-4 w-20 bg-[#334155] rounded" />
            <div className="h-4 w-32 bg-[#334155] rounded" />
          </div>
          <div className="h-5 w-24 bg-[#334155] rounded-md" />
          <div className="h-4 w-40 bg-[#334155] rounded" />
          <div className="h-7 w-20 bg-[#334155] rounded" />
        </div>
      ))}
    </div>
  );
}

// Sub-component: Empty State with Action
function EventTableEmpty({ onResetFilters }: { onResetFilters: () => void }) {
  return (
    <div className="py-16 px-4 text-center space-y-3">
      <div className="w-12 h-12 rounded-full bg-[#10B981]/15 border border-[#10B981]/30 flex items-center justify-center text-[#10B981] mx-auto">
        <ShieldCheck className="w-6 h-6" />
      </div>
      <div className="space-y-1">
        <p className="text-sm font-semibold text-[#F9FAFB]">
          Không tìm thấy sự kiện vi phạm an toàn nào
        </p>
        <p className="text-xs text-[#9CA3AF] max-w-sm mx-auto">
          Tất cả thông số buồng lái bình thường hoặc bộ lọc hiện tại chưa khớp với bản ghi nào.
        </p>
      </div>
      <button
        type="button"
        onClick={onResetFilters}
        className="h-8 px-4 rounded-md bg-[#1E293B] hover:bg-[#334155] text-xs font-medium text-[#06B6D4] transition-colors"
      >
        Đặt lại toàn bộ bộ lọc
      </button>
    </div>
  );
}

// Sub-component: Slide-over Drawer for Event Details (Task-First Inspection)
function EventDetailsDrawer({
  event,
  onClose,
}: {
  event: SafetyEventRecord;
  onClose: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-title"
      className="fixed inset-0 z-50 overflow-hidden"
    >
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="fixed inset-0 bg-black/60 backdrop-blur-xs transition-opacity"
      />

      {/* Slide-over panel */}
      <div className="fixed inset-y-0 right-0 max-w-full flex pl-10">
        <aside className="w-screen max-w-xl bg-[#111827] border-l border-[#1F2937] shadow-2xl flex flex-col justify-between overflow-hidden">
          {/* Drawer Header */}
          <div className="p-5 border-b border-[#1F2937] flex items-center justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-mono font-bold text-[#06B6D4] text-base">
                  #{event.id}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-mono font-medium ${
                    event.severity === 'DANGER'
                      ? 'bg-rose-500/10 text-rose-400 ring-1 ring-inset ring-rose-500/20'
                      : 'bg-amber-500/10 text-amber-400 ring-1 ring-inset ring-amber-500/20'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      event.severity === 'DANGER' ? 'bg-rose-500' : 'bg-amber-500'
                    }`}
                  />
                  {event.severity === 'DANGER' ? 'Nguy hiểm' : 'Cảnh báo'}
                </span>
              </div>
              <h2 id="drawer-title" className="text-base font-bold text-[#F9FAFB]">
                {event.behavior}
              </h2>
              <p className="text-xs font-mono text-[#9CA3AF]">
                {event.dateStr} lúc {event.timestamp} ({event.source})
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng ngăn kéo"
              className="p-2 rounded-lg bg-[#0B0F19] text-[#9CA3AF] hover:text-[#F9FAFB] hover:bg-[#1E293B] transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Drawer Body */}
          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {/* HUD Landmark Preview */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[#9CA3AF] uppercase tracking-wider">
                Mô phỏng Landmark lúc xảy ra sự kiện
              </div>
              <div className="rounded-xl overflow-hidden border border-[#1F2937] bg-[#0B0F19]">
                <CabinHudCanvas
                  scenario={event.scenarioType}
                  severity={event.severity}
                  ear={event.ear}
                  mar={event.mar}
                  perclos={event.perclos}
                  yaw={event.yaw}
                  pitch={event.pitch}
                  roll={event.roll}
                  fps={58.4}
                  detMs={4.2}
                  kptMs={6.8}
                  stgcnMs={3.1}
                  compactMode={true}
                />
              </div>
            </div>

            {/* Recessed Group: Forensic Metrics (Layer 2 Surface) */}
            <div className="bg-[#0B0F19] rounded-xl p-4 space-y-3">
              <div className="text-xs font-semibold text-[#9CA3AF] uppercase tracking-wider">
                Chỉ số trích xuất pháp y
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="bg-[#111827]/70 rounded-lg p-2.5">
                  <div className="text-[11px] text-[#9CA3AF]">EAR (Mắt)</div>
                  <div className="text-sm font-mono font-bold tabular-nums text-[#F9FAFB]">
                    {event.ear.toFixed(2)}
                  </div>
                </div>
                <div className="bg-[#111827]/70 rounded-lg p-2.5">
                  <div className="text-[11px] text-[#9CA3AF]">MAR (Miệng)</div>
                  <div className="text-sm font-mono font-bold tabular-nums text-[#F9FAFB]">
                    {event.mar.toFixed(2)}
                  </div>
                </div>
                <div className="bg-[#111827]/70 rounded-lg p-2.5">
                  <div className="text-[11px] text-[#9CA3AF]">PERCLOS 60s</div>
                  <div className="text-sm font-mono font-bold tabular-nums text-[#F9FAFB]">
                    {event.perclos.toFixed(1)}%
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="bg-[#111827]/70 rounded-lg p-2.5">
                  <div className="text-[11px] text-[#9CA3AF]">Yaw (Góc quay)</div>
                  <div className="text-sm font-mono font-bold tabular-nums text-[#F9FAFB]">
                    {event.yaw.toFixed(1)}°
                  </div>
                </div>
                <div className="bg-[#111827]/70 rounded-lg p-2.5">
                  <div className="text-[11px] text-[#9CA3AF]">Pitch (Góc cúi)</div>
                  <div className="text-sm font-mono font-bold tabular-nums text-[#F9FAFB]">
                    {event.pitch.toFixed(1)}°
                  </div>
                </div>
                <div className="bg-[#111827]/70 rounded-lg p-2.5">
                  <div className="text-[11px] text-[#9CA3AF]">Roll (Góc nghiêng)</div>
                  <div className="text-sm font-mono font-bold tabular-nums text-[#F9FAFB]">
                    {event.roll.toFixed(1)}°
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-[#1F2937]/60 flex items-center justify-between text-xs font-mono text-[#9CA3AF]">
                <span>Thời lượng vi phạm:</span>
                <span className="text-[#F9FAFB] font-bold tabular-nums">
                  {event.durationSec.toFixed(1)} giây
                </span>
              </div>
              <div className="flex items-center justify-between text-xs font-mono text-[#9CA3AF]">
                <span>Hành khách trong xe:</span>
                <span className="text-[#F9FAFB]">{event.occupantCount} người</span>
              </div>
              <div className="flex items-center justify-between text-xs font-mono text-[#9CA3AF]">
                <span>Mô hình suy luận:</span>
                <span className="text-[#06B6D4] font-medium">{event.backend}</span>
              </div>
            </div>
          </div>

          {/* Drawer Footer Actions */}
          <div className="p-4 border-t border-[#1F2937] bg-[#0B0F19] flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-md border border-[#334155] text-xs font-medium text-[#F9FAFB] hover:bg-[#1E293B] transition-colors"
            >
              Đóng ngăn kéo
            </button>
            <Link
              href={`/events/${event.id}`}
              className="h-9 px-4 rounded-md bg-[#06B6D4] hover:bg-[#06B6D4]/90 text-[#0B0F19] font-bold text-xs flex items-center gap-1.5 transition-colors"
            >
              <span>Xem toàn bộ hồ sơ pháp y</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}

export default function EventLogPage() {
  const { events, addSafetyEvent } = useCabinGuard();

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<'ALL' | 'DANGER' | 'WARN' | 'DROWSY' | 'PHONE' | 'YAWN'>('ALL');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'Webcam Live' | 'Video Upload'>('ALL');
  const [inspectEvent, setInspectEvent] = useState<SafetyEventRecord | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  // Compute category counts for Quick Filter Segmented Tabs
  const counts = useMemo(() => {
    return {
      all: events.length,
      danger: events.filter((e) => e.severity === 'DANGER').length,
      warn: events.filter((e) => e.severity === 'WARN').length,
      drowsy: events.filter((e) => e.behavior === 'Buồn ngủ' || e.behavior === 'Vi giấc ngủ').length,
      phone: events.filter((e) => e.behavior === 'Dùng điện thoại').length,
      yawn: events.filter((e) => e.behavior === 'Ngáp').length,
    };
  }, [events]);

  // Filter events based on activeTab, searchQuery, and sourceFilter
  const filteredEvents = useMemo(() => {
    return filterSafetyEvents(events, {
      query: searchQuery,
      behavior:
        activeTab === 'DROWSY'
          ? 'Buồn ngủ'
          : activeTab === 'PHONE'
          ? 'Dùng điện thoại'
          : activeTab === 'YAWN'
          ? 'Ngáp'
          : 'Tất cả',
      severity:
        activeTab === 'DANGER'
          ? 'DANGER'
          : activeTab === 'WARN'
          ? 'WARN'
          : 'ALL',
      source: sourceFilter,
    });
  }, [events, searchQuery, activeTab, sourceFilter]);

  const handleRefreshEvents = async () => {
    setIsRefreshing(true);
    setFetchError(null);
    try {
      const data = await apiClient.getEvents(50, 0);
      if (data && data.length > 0) {
        data.forEach((be) => {
          const behavior: SafetyEventRecord['behavior'] =
            be.event_type === 'MICROSLEEP'
              ? 'Vi giấc ngủ'
              : be.event_type === 'YAWN'
              ? 'Ngáp'
              : be.event_type === 'PHONE_USE'
              ? 'Dùng điện thoại'
              : be.event_type === 'UNBELTED'
              ? 'Không cài dây an toàn'
              : 'Rời mắt khỏi đường';

          const scenarioType: SimulationScenario =
            be.event_type === 'MICROSLEEP'
              ? 'drowsy'
              : be.event_type === 'YAWN'
              ? 'yawning'
              : be.event_type === 'PHONE_USE'
              ? 'phone'
              : be.event_type === 'UNBELTED'
              ? 'unbelted'
              : 'distracted';

          addSafetyEvent({
            id: `EVT-${be.id.toString().padStart(4, '0')}`,
            timestamp: be.timestamp.includes('T') ? be.timestamp.split('T')[1].slice(0, 8) : be.timestamp,
            dateStr: be.timestamp.includes('T') ? be.timestamp.split('T')[0] : '2026-10-27',
            behavior,
            severity: be.severity === 'HIGH' ? 'DANGER' : 'WARN',
            source: 'Webcam Live',
            backend: 'PyTorch FP32',
            ear: Number(be.metrics?.ear ?? 0.22),
            mar: Number(be.metrics?.mar ?? 0.18),
            perclos: Number(be.metrics?.perclos ?? 0.05),
            yaw: Number(be.metrics?.yaw ?? 0.0),
            pitch: Number(be.metrics?.pitch ?? 0.0),
            roll: Number(be.metrics?.roll ?? 0.0),
            durationSec: 2.0,
            occupantCount: Number(be.metrics?.occupants_count ?? 1),
            seatbeltStatus: 'Đã thắt',
            metricsSummary: be.reason,
            scenarioType,
          });
        });
      }
      setExportNotice('Đã đồng bộ danh sách sự kiện từ SQLite Database!');
      setTimeout(() => setExportNotice(null), 3000);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Không thể kết nối Backend SQLite');
    } finally {
      setIsRefreshing(false);
    }
  };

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
    a.download = `cabinguard_events_20261027.${format}`;
    a.click();
    URL.revokeObjectURL(url);
    setExportNotice(`Đã tải xuống báo cáo cabinguard_events_20261027.${format} (${filteredEvents.length} bản ghi)`);
    setTimeout(() => setExportNotice(null), 3500);
  };

  const resetAllFilters = () => {
    setSearchQuery('');
    setActiveTab('ALL');
    setSourceFilter('ALL');
  };

  return (
    <main className="flex-1 bg-[#0B0F19] py-6 px-4 sm:px-6 lg:px-8">
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Header: Title, Subtitle & 1 Primary CTA */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[#F9FAFB]">
              Nhật Ký Sự Kiện Vi Phạm &amp; Thống Kê An Toàn
            </h1>
            <p className="text-xs sm:text-sm text-[#9CA3AF] mt-0.5">
              Lưu trữ bằng chứng an toàn buồng lái thời gian thực. Hỗ trợ tra cứu pháp y và xuất báo cáo.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            {exportNotice && (
              <span className="px-3 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-xs font-mono text-emerald-400">
                {exportNotice}
              </span>
            )}
            {/* Outline Action Buttons */}
            <button
              type="button"
              onClick={() => handleExport('csv')}
              className="h-9 px-3 rounded-md bg-[#1E293B] hover:bg-[#334155] border border-[#334155] text-xs font-mono text-[#F9FAFB] flex items-center gap-1.5 transition-colors"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
              <span>Xuất CSV</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('json')}
              className="h-9 px-3 rounded-md bg-[#1E293B] hover:bg-[#334155] border border-[#334155] text-xs font-mono text-[#F9FAFB] flex items-center gap-1.5 transition-colors"
            >
              <FileJson className="w-3.5 h-3.5 text-[#06B6D4]" />
              <span>Xuất JSON</span>
            </button>

            {/* 1 Primary CTA */}
            <button
              type="button"
              disabled={isRefreshing}
              onClick={handleRefreshEvents}
              className="h-9 px-4 rounded-md bg-[#06B6D4] hover:bg-[#06B6D4]/90 disabled:opacity-50 text-[#0B0F19] font-bold text-xs font-mono flex items-center gap-1.5 transition-colors shadow-xs"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{isRefreshing ? 'Đang đồng bộ...' : 'Đồng bộ SQLite'}</span>
            </button>
          </div>
        </div>

        {/* 4 Summary Cards (Surface Layer 1: Clean 1px border, subtle shadow) */}
        <section aria-label="Thống kê KPI an toàn" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-[#111827] border border-[#1F2937] rounded-xl p-4 space-y-1 shadow-xs">
            <div className="text-xs font-medium text-[#9CA3AF]">Tổng số sự kiện</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-[#F9FAFB]">
              {counts.all} bản ghi
            </div>
            <div className="text-xs font-mono text-[#64748B]">Cập nhật phiên làm việc</div>
          </div>

          <div className="bg-[#111827] border border-[#1F2937] rounded-xl p-4 space-y-1 shadow-xs">
            <div className="text-xs font-medium text-[#9CA3AF]">Sự kiện Nguy hiểm</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-rose-400">
              {counts.danger} lần
            </div>
            <div className="text-xs text-[#9CA3AF]">Buồn ngủ / Dùng điện thoại</div>
          </div>

          <div className="bg-[#111827] border border-[#1F2937] rounded-xl p-4 space-y-1 shadow-xs">
            <div className="text-xs font-medium text-[#9CA3AF]">Sự kiện Chú ý</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-amber-400">
              {counts.warn} lần
            </div>
            <div className="text-xs text-[#9CA3AF]">Ngáp / Quay đầu mất tập trung</div>
          </div>

          <div className="bg-[#111827] border border-[#1F2937] rounded-xl p-4 space-y-1 shadow-xs">
            <div className="text-xs font-medium text-[#9CA3AF]">Điểm An Toàn Hành Trình</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-emerald-400">
              86/100 · Tốt
            </div>
            <div className="text-xs text-[#9CA3AF]">Chuẩn đánh giá Euro NCAP</div>
          </div>
        </section>

        {/* Mẫu 1: Quick Filter Segmented Tabs kèm số đếm (1-Click Triage) */}
        <section aria-label="Bộ lọc nhanh theo nhóm" className="flex flex-wrap items-center justify-between gap-3 bg-[#111827] border border-[#1F2937] rounded-xl p-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'ALL' as const, label: 'Tất cả', count: counts.all },
              { id: 'DANGER' as const, label: 'Nguy hiểm', count: counts.danger, color: 'text-rose-400' },
              { id: 'WARN' as const, label: 'Cảnh báo', count: counts.warn, color: 'text-amber-400' },
              { id: 'DROWSY' as const, label: 'Buồn ngủ', count: counts.drowsy },
              { id: 'PHONE' as const, label: 'Điện thoại', count: counts.phone },
              { id: 'YAWN' as const, label: 'Ngáp', count: counts.yawn },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all flex items-center gap-1.5 ${
                  activeTab === tab.id
                    ? 'bg-[#1E293B] text-[#06B6D4] ring-1 ring-[#06B6D4]/40 font-semibold'
                    : 'text-[#9CA3AF] hover:text-[#F9FAFB] hover:bg-[#1E293B]/50'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`text-[11px] font-mono tabular-nums px-1.5 py-0.2 rounded-full ${
                    activeTab === tab.id
                      ? 'bg-[#06B6D4]/20 text-[#06B6D4]'
                      : 'bg-[#0B0F19] text-[#64748B]'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          {/* Search & Source filter */}
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                aria-label="Tìm kiếm theo mã sự kiện"
                type="text"
                placeholder="Tìm mã (#EVT-0892)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-8 pl-8 pr-3 w-44 rounded-md bg-[#0B0F19] border border-[#334155] focus:border-[#06B6D4] text-xs font-mono text-[#F9FAFB] outline-none"
              />
            </div>
            <select
              aria-label="Lọc theo nguồn dữ liệu"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as 'ALL' | 'Webcam Live' | 'Video Upload')}
              className="h-8 px-2.5 rounded-md bg-[#0B0F19] border border-[#334155] text-xs text-[#F9FAFB] outline-none"
            >
              <option value="ALL">Nguồn: Tất cả</option>
              <option value="Webcam Live">Webcam Live</option>
              <option value="Video Upload">Video Upload</option>
            </select>
          </div>
        </section>

        {/* Main Work Surface: Table with 5-6 Clean Columns & Hover-Reveal Actions */}
        <section className="bg-[#111827] border border-[#1F2937] rounded-xl overflow-hidden shadow-xs">
          {fetchError && (
            <div className="p-3.5 bg-rose-500/10 border-b border-rose-500/30 flex items-center justify-between text-xs text-rose-400">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Không thể kết nối cơ sở dữ liệu: {fetchError}</span>
              </div>
              <button
                type="button"
                onClick={handleRefreshEvents}
                className="px-2.5 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 font-semibold text-xs transition-colors"
              >
                Thử lại
              </button>
            </div>
          )}

          {isRefreshing && events.length === 0 ? (
            <EventTableSkeleton />
          ) : filteredEvents.length === 0 ? (
            <EventTableEmpty onResetFilters={resetAllFilters} />
          ) : (
            <div className={`overflow-x-auto ${isRefreshing ? 'opacity-60 transition-opacity' : ''}`}>
              <table className="w-full text-left border-collapse text-sm">
                <thead className="bg-[#0B0F19] border-b border-[#1F2937] text-xs font-mono text-[#9CA3AF]">
                  <tr>
                    <th className="py-3 px-4">Mã SK &amp; Thời gian</th>
                    <th className="py-3 px-4">Loại hành vi &amp; Nguồn</th>
                    <th className="py-3 px-4">Mức độ an toàn</th>
                    <th className="py-3 px-4">Chỉ số kỹ thuật lúc vi phạm</th>
                    <th className="py-3 px-4 text-right">Chi tiết</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1F2937]">
                  {filteredEvents.map((ev) => (
                    <tr
                      key={ev.id}
                      onClick={() => setInspectEvent(ev)}
                      className="group hover:bg-[#1E293B]/50 cursor-pointer transition-colors"
                    >
                      {/* Column 1: ID & Time */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono tabular-nums font-semibold text-[#06B6D4]">
                          #{ev.id}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-[#64748B]">
                          {ev.timestamp} · {ev.dateStr}
                        </div>
                      </td>

                      {/* Column 2: Behavior & Source */}
                      <td className="py-3 px-4">
                        <div className="font-medium text-[#F9FAFB]">{ev.behavior}</div>
                        <div className="text-xs text-[#64748B] font-mono">
                          {ev.source} · {ev.backend}
                        </div>
                      </td>

                      {/* Column 3: Dot Status Badge (Visual Whispering) */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-mono font-medium ${
                            ev.severity === 'DANGER'
                              ? 'bg-rose-500/10 text-rose-400 ring-1 ring-inset ring-rose-500/20'
                              : 'bg-amber-500/10 text-amber-400 ring-1 ring-inset ring-amber-500/20'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              ev.severity === 'DANGER' ? 'bg-rose-500 animate-pulse' : 'bg-amber-500'
                            }`}
                          />
                          {ev.severity === 'DANGER' ? 'Nguy hiểm' : 'Cảnh báo'}
                        </span>
                      </td>

                      {/* Column 4: Key Metrics */}
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#9CA3AF]">
                        <div className="text-[#F9FAFB]">{ev.metricsSummary}</div>
                        <div className="text-[11px] text-[#64748B] mt-0.5">
                          EAR: {ev.ear.toFixed(2)} | MAR: {ev.mar.toFixed(2)} | PERCLOS: {ev.perclos.toFixed(1)}%
                        </div>
                      </td>

                      {/* Column 5: Hover-Reveal Action Button */}
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2 opacity-80 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setInspectEvent(ev);
                            }}
                            className="h-7 px-2.5 rounded bg-[#1E293B] hover:bg-[#06B6D4] text-[#06B6D4] hover:text-[#0B0F19] font-medium text-xs font-mono inline-flex items-center gap-1 transition-colors"
                          >
                            <span>Xem</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Mẫu 2: Slide-Over Drawer for Event Forensic Details */}
      {inspectEvent && (
        <EventDetailsDrawer
          event={inspectEvent}
          onClose={() => setInspectEvent(null)}
        />
      )}
    </main>
  );
}
