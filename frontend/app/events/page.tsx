'use client';

import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import {
  Search,
  ShieldCheck,
  ArrowRight,
  FileSpreadsheet,
  FileJson,
  RotateCcw,
  AlertTriangle,
  ChevronRight,
  X,
} from 'lucide-react';
import { useCabinGuard } from '@/lib/cabinguard-context';
import { apiClient } from '@/lib/api-client';
import {
  filterSafetyEvents,
  eventsToCSV,
  type SafetyEventRecord,
} from '@/lib/cabinguard-logic';
import CabinHudCanvas from '@/components/CabinHudCanvas';

// Sub-component: Skeleton Loading State (5 rows)
function EventTableSkeleton() {
  return (
    <div className="p-4 space-y-3 animate-pulse" role="status" aria-label="Đang tải dữ liệu">
      {[1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="h-14 bg-muted/60 rounded-xl flex items-center justify-between px-4 border border-border-subtle">
          <div className="flex items-center gap-3">
            <div className="h-4 w-20 bg-card rounded" />
            <div className="h-4 w-32 bg-card rounded" />
          </div>
          <div className="h-5 w-24 bg-card rounded-md" />
          <div className="h-4 w-40 bg-card rounded" />
          <div className="h-7 w-20 bg-card rounded" />
        </div>
      ))}
    </div>
  );
}

// Sub-component: Empty State with Action
function EventTableEmpty({ onResetFilters }: { onResetFilters: () => void }) {
  return (
    <div className="py-16 px-4 text-center space-y-3">
      <div className="w-12 h-12 rounded-full bg-safe-bg border border-safe/30 flex items-center justify-center text-safe mx-auto">
        <ShieldCheck className="w-6 h-6" />
      </div>
      <div className="space-y-1">
        <p className="text-sm font-semibold text-foreground">
          Không tìm thấy sự kiện vi phạm an toàn nào
        </p>
        <p className="text-xs text-muted-foreground max-w-sm mx-auto">
          Tất cả thông số buồng lái bình thường hoặc bộ lọc hiện tại chưa khớp với bản ghi nào.
        </p>
      </div>
      <button
        type="button"
        onClick={onResetFilters}
        className="h-8 px-4 rounded-lg bg-muted hover:bg-card border border-border text-xs font-medium text-primary transition-colors"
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
        className="fixed inset-0 bg-black/75 backdrop-blur-xs transition-opacity"
      />

      {/* Slide-over panel */}
      <div className="fixed inset-y-0 right-0 max-w-full flex pl-10">
        <aside className="w-screen max-w-xl bg-card border-l border-border shadow-2xl flex flex-col justify-between overflow-hidden">
          {/* Drawer Header */}
          <div className="p-5 border-b border-border flex items-center justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-mono font-bold text-primary text-base">
                  #{event.id}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-mono font-medium ${
                    event.severity === 'DANGER'
                      ? 'bg-danger-bg text-rose-300 border border-danger/30'
                      : 'bg-warning-bg text-amber-300 border border-warning/30'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      event.severity === 'DANGER' ? 'bg-danger animate-pulse' : 'bg-warning'
                    }`}
                  />
                  {event.severity === 'DANGER' ? 'Nguy hiểm' : 'Cảnh báo'}
                </span>
              </div>
              <h2 id="drawer-title" className="text-base font-bold text-foreground">
                {event.behavior} ({event.timestamp} · {event.dateStr})
              </h2>
            </div>

            <button
              type="button"
              aria-label="Đóng ngăn kéo"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-muted text-muted-foreground hover:text-foreground border border-border transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Drawer Body */}
          <div className="p-5 space-y-4 overflow-y-auto flex-1">
            {/* Visual Evidence Viewport */}
            <div className="space-y-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Ảnh / Clip Bằng Chứng Hộp Đen:
              </span>
              <div className="relative rounded-xl border border-border bg-muted overflow-hidden shadow-xs">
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

            {/* Metrics Breakdown (Surface Layer 2: Recessed Inset) */}
            <div className="bg-muted border border-border-subtle rounded-xl p-4 space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Thông số đo lường tại thời điểm vi phạm:
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="bg-card/70 border border-border-subtle rounded-lg p-2.5">
                  <div className="text-[11px] text-muted-foreground">Chỉ số EAR</div>
                  <div className={`text-sm font-mono font-bold tabular-nums ${event.ear < 0.22 ? 'text-rose-400' : 'text-emerald-400'}`}>
                    {event.ear.toFixed(2)}
                  </div>
                </div>
                <div className="bg-card/70 border border-border-subtle rounded-lg p-2.5">
                  <div className="text-[11px] text-muted-foreground">Chỉ số MAR</div>
                  <div className="text-sm font-mono font-bold tabular-nums text-foreground">
                    {event.mar.toFixed(2)}
                  </div>
                </div>
                <div className="bg-card/70 border border-border-subtle rounded-lg p-2.5">
                  <div className="text-[11px] text-muted-foreground">PERCLOS 60s</div>
                  <div className={`text-sm font-mono font-bold tabular-nums ${event.perclos > 15 ? 'text-rose-400' : 'text-emerald-400'}`}>
                    {event.perclos.toFixed(1)}%
                  </div>
                </div>
                <div className="bg-card/70 border border-border-subtle rounded-lg p-2.5">
                  <div className="text-[11px] text-muted-foreground">Pitch (Cúi đầu)</div>
                  <div className="text-sm font-mono font-bold tabular-nums text-foreground">
                    {event.pitch.toFixed(1)}°
                  </div>
                </div>
                <div className="bg-card/70 border border-border-subtle rounded-lg p-2.5">
                  <div className="text-[11px] text-muted-foreground">Yaw (Quay đầu)</div>
                  <div className="text-sm font-mono font-bold tabular-nums text-foreground">
                    {event.yaw.toFixed(1)}°
                  </div>
                </div>
                <div className="bg-card/70 border border-border-subtle rounded-lg p-2.5">
                  <div className="text-[11px] text-muted-foreground">Roll (Góc nghiêng)</div>
                  <div className="text-sm font-mono font-bold tabular-nums text-foreground">
                    {event.roll.toFixed(1)}°
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-border/60 flex items-center justify-between text-xs font-mono text-muted-foreground">
                <span>Thời lượng vi phạm:</span>
                <span className="text-foreground font-bold tabular-nums">
                  {event.durationSec.toFixed(1)} giây
                </span>
              </div>
              <div className="flex items-center justify-between text-xs font-mono text-muted-foreground">
                <span>Hành khách trong xe:</span>
                <span className="text-foreground">{event.occupantCount} người</span>
              </div>
              <div className="flex items-center justify-between text-xs font-mono text-muted-foreground">
                <span>Mô hình suy luận:</span>
                <span className="text-primary font-medium">{event.backend}</span>
              </div>
            </div>
          </div>

          {/* Drawer Footer Actions */}
          <div className="p-4 border-t border-border bg-card flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg border border-border text-xs font-medium text-foreground bg-muted hover:bg-muted/80 transition-colors"
            >
              Đóng ngăn kéo
            </button>
            <Link
              href={`/events/${event.id}`}
              className="h-9 px-4 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground font-bold text-xs flex items-center gap-1.5 transition-colors shadow-xs"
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
  const { events, refreshEvents } = useCabinGuard();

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
      await apiClient.getEvents(1, 0);
      await refreshEvents();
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
    <main className="flex-1 bg-background text-foreground py-6 px-4 sm:px-6 lg:px-8 selection:bg-primary/20 selection:text-primary">
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Header: Title, Subtitle & 1 Primary CTA */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              Nhật Ký Sự Kiện Vi Phạm &amp; Thống Kê An Toàn
            </h1>
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              Lưu trữ bằng chứng an toàn buồng lái thời gian thực. Hỗ trợ tra cứu pháp y và xuất báo cáo.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            {exportNotice && (
              <span className="px-3 py-1 rounded-lg bg-safe-bg border border-safe/30 text-xs font-mono text-emerald-400">
                {exportNotice}
              </span>
            )}
            {/* Outline Action Buttons */}
            <button
              type="button"
              onClick={() => handleExport('csv')}
              className="h-9 px-3 rounded-lg bg-muted hover:bg-card border border-border text-xs font-mono text-foreground flex items-center gap-1.5 transition-colors"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
              <span>Xuất CSV</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('json')}
              className="h-9 px-3 rounded-lg bg-muted hover:bg-card border border-border text-xs font-mono text-foreground flex items-center gap-1.5 transition-colors"
            >
              <FileJson className="w-3.5 h-3.5 text-primary" />
              <span>Xuất JSON</span>
            </button>

            {/* 1 Primary CTA */}
            <button
              type="button"
              disabled={isRefreshing}
              onClick={handleRefreshEvents}
              className="h-9 px-4 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-50 text-primary-foreground font-bold text-xs font-mono flex items-center gap-1.5 transition-colors shadow-xs"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{isRefreshing ? 'Đang đồng bộ...' : 'Đồng bộ SQLite'}</span>
            </button>
          </div>
        </div>

        {/* 4 Summary Cards (Surface Layer 1: Clean 1px border, subtle shadow) */}
        <section aria-label="Thống kê KPI an toàn" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-card border border-border rounded-xl p-4 space-y-1 shadow-xs">
            <div className="text-xs font-medium text-muted-foreground">Tổng số sự kiện</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-foreground">
              {counts.all} bản ghi
            </div>
            <div className="text-xs font-mono text-muted-foreground/70">Cập nhật phiên làm việc</div>
          </div>

          <div className="bg-card border border-border rounded-xl p-4 space-y-1 shadow-xs">
            <div className="text-xs font-medium text-muted-foreground">Sự kiện Nguy hiểm</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-rose-400">
              {counts.danger} lần
            </div>
            <div className="text-xs text-muted-foreground">Buồn ngủ / Dùng điện thoại</div>
          </div>

          <div className="bg-card border border-border rounded-xl p-4 space-y-1 shadow-xs">
            <div className="text-xs font-medium text-muted-foreground">Sự kiện Chú ý</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-amber-400">
              {counts.warn} lần
            </div>
            <div className="text-xs text-muted-foreground">Ngáp / Quay đầu mất tập trung</div>
          </div>

          <div className="bg-card border border-border rounded-xl p-4 space-y-1 shadow-xs">
            <div className="text-xs font-medium text-muted-foreground">Điểm An Toàn Hành Trình</div>
            <div className="text-[28px] leading-[34px] font-bold font-mono tabular-nums text-emerald-400">
              86/100 · Tốt
            </div>
            <div className="text-xs text-muted-foreground">Chuẩn đánh giá Euro NCAP</div>
          </div>
        </section>

        {/* Quick Filter Segmented Tabs kèm số đếm (1-Click Triage) */}
        <section aria-label="Bộ lọc nhanh theo nhóm" className="flex flex-wrap items-center justify-between gap-3 bg-card border border-border rounded-xl p-2.5">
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
                    ? 'bg-muted text-primary border border-border font-semibold shadow-xs'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`text-[11px] font-mono tabular-nums px-1.5 py-0.2 rounded-full ${
                    activeTab === tab.id
                      ? 'bg-primary/20 text-primary'
                      : 'bg-muted text-muted-foreground'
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
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                aria-label="Tìm kiếm theo mã sự kiện"
                type="text"
                placeholder="Tìm mã (#EVT-0892)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-8 pl-8 pr-3 w-44 rounded-lg bg-muted border border-border focus:border-primary text-xs font-mono text-foreground outline-none transition-colors"
              />
            </div>
            <select
              aria-label="Lọc theo nguồn dữ liệu"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as 'ALL' | 'Webcam Live' | 'Video Upload')}
              className="h-8 px-2.5 rounded-lg bg-muted border border-border text-xs text-foreground outline-none cursor-pointer"
            >
              <option value="ALL">Nguồn: Tất cả</option>
              <option value="Webcam Live">Webcam Live</option>
              <option value="Video Upload">Video Upload</option>
            </select>
          </div>
        </section>

        {/* Main Work Surface: Table with Clean Columns & Hover-Reveal Actions */}
        <section className="bg-card border border-border rounded-xl overflow-hidden shadow-xs">
          {fetchError && (
            <div className="p-3.5 bg-danger-bg border-b border-danger/30 flex items-center justify-between text-xs text-rose-300">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                <span>Không thể kết nối cơ sở dữ liệu: {fetchError}</span>
              </div>
              <button
                type="button"
                onClick={handleRefreshEvents}
                className="px-2.5 py-1 rounded-lg bg-danger/20 hover:bg-danger/30 font-semibold text-xs transition-colors"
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
                <thead className="bg-muted border-b border-border text-xs font-mono text-muted-foreground">
                  <tr>
                    <th className="py-3 px-4">Mã SK &amp; Thời gian</th>
                    <th className="py-3 px-4">Loại hành vi &amp; Nguồn</th>
                    <th className="py-3 px-4">Mức độ an toàn</th>
                    <th className="py-3 px-4">Chỉ số kỹ thuật lúc vi phạm</th>
                    <th className="py-3 px-4 text-right">Chi tiết</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {filteredEvents.map((ev) => (
                    <tr
                      key={ev.id}
                      onClick={() => setInspectEvent(ev)}
                      className="group hover:bg-muted/40 cursor-pointer transition-colors"
                    >
                      {/* Column 1: ID & Time */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono tabular-nums font-semibold text-primary">
                          #{ev.id}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-muted-foreground">
                          {ev.timestamp} · {ev.dateStr}
                        </div>
                      </td>

                      {/* Column 2: Behavior & Source */}
                      <td className="py-3 px-4">
                        <div className="font-medium text-foreground">{ev.behavior}</div>
                        <div className="text-xs text-muted-foreground font-mono">
                          {ev.source} · {ev.backend}
                        </div>
                      </td>

                      {/* Column 3: Dot Status Badge */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-mono font-medium ${
                            ev.severity === 'DANGER'
                              ? 'bg-danger-bg text-rose-300 border border-danger/30'
                              : 'bg-warning-bg text-amber-300 border border-warning/30'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              ev.severity === 'DANGER' ? 'bg-danger animate-pulse' : 'bg-warning'
                            }`}
                          />
                          {ev.severity === 'DANGER' ? 'Nguy hiểm' : 'Cảnh báo'}
                        </span>
                      </td>

                      {/* Column 4: Key Metrics */}
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-muted-foreground">
                        <div className="text-foreground">{ev.metricsSummary}</div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          EAR: {ev.ear.toFixed(2)} | MAR: {ev.mar.toFixed(2)} | PERCLOS: {ev.perclos.toFixed(1)}%
                        </div>
                      </td>

                      {/* Column 5: Hover-Reveal Action Button */}
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2 opacity-85 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setInspectEvent(ev);
                            }}
                            className="h-7 px-2.5 rounded-md bg-muted hover:bg-primary text-primary hover:text-primary-foreground font-medium text-xs font-mono inline-flex items-center gap-1 transition-colors border border-border"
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

      {/* Slide-Over Drawer for Event Forensic Details */}
      {inspectEvent && (
        <EventDetailsDrawer
          event={inspectEvent}
          onClose={() => setInspectEvent(null)}
        />
      )}
    </main>
  );
}
