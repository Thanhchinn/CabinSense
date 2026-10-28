'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Shield, Menu, X, Cpu, AlertTriangle, RefreshCw, KeyRound } from 'lucide-react';
import { useCabinGuard } from '@/lib/cabinguard-context';

const NAV_LINKS = [
  { href: '/', label: 'Tổng Quan' },
  { href: '/monitor', label: 'Giám Sát Thực' },
  { href: '/upload', label: 'Kiểm Thử Video' },
  { href: '/events', label: 'Nhật Ký' },
  { href: '/benchmark', label: 'Benchmark' },
  { href: '/pipeline', label: 'Kiến Trúc' },
  { href: '/calibration', label: 'Hiệu Chuẩn' },
  { href: '/settings', label: 'Cấu Hình' },
];

export default function TopNavbar() {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const {
    activeBackend,
    backendConnectionState,
    systemStatus,
    checkBackendConnection,
    submitAccessToken,
  } = useCabinGuard();
  const [accessCode, setAccessCode] = useState('');

  const handleRefreshStatus = () => {
    checkBackendConnection();
  };

  const handleSubmitAccessCode: React.ComponentProps<'form'>['onSubmit'] = (e) => {
    e.preventDefault();
    if (!accessCode.trim()) return;
    void submitAccessToken(accessCode);
    setAccessCode('');
  };

  return (
    <>
      <header className="sticky top-0 z-50 h-14 bg-[#0B0F19]/85 backdrop-blur-md border-b border-[#1F2937]/80 px-4 lg:px-6 flex items-center justify-between gap-4">
        {/* Zone 1: Brand Logo & Project Title */}
        <div className="flex items-center gap-3 shrink-0">
          <Link
            href="/"
            className="flex items-center gap-2.5 text-[#F9FAFB] font-bold tracking-tight text-sm sm:text-base whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#06B6D4]"
          >
            <span className="w-7 h-7 rounded-lg bg-[#06B6D4]/15 border border-[#06B6D4]/30 flex items-center justify-center text-[#06B6D4] shadow-xs">
              <Shield className="w-4 h-4" />
            </span>
            <span>CabinGuard AI</span>
            <span className="text-[11px] font-mono font-medium text-[#64748B]">v1.0</span>
          </Link>
        </div>

        {/* Zone 2: Navigation Links */}
        <nav aria-label="Điều hướng chính" className="hidden xl:flex items-center gap-1">
          {NAV_LINKS.map((item) => {
            const isActive =
              item.href === '/'
                ? pathname === '/'
                : pathname === item.href || pathname.startsWith(item.href + '/');
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-[#1E293B] text-[#06B6D4] font-semibold ring-1 ring-[#06B6D4]/30'
                    : 'text-[#9CA3AF] hover:text-[#F9FAFB] hover:bg-[#1E293B]/50'
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* Zone 3: Backend GPU/CPU Telemetry Status & Quick Action */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleRefreshStatus}
            title={
              backendConnectionState === 'online'
                ? `FastAPI :8000 Online • Thiết bị: ${systemStatus?.device || 'CPU'} • Mô hình: ${systemStatus?.model || 'YOLO11n-Pose'}`
                : backendConnectionState === 'checking'
                ? 'Đang kiểm tra kết nối máy chủ FastAPI :8000...'
                : 'Máy chủ FastAPI :8000 chưa bật. Bấm để thử lại (chạy: python backend/run_server.py)'
            }
            className="hidden sm:flex items-center gap-2 px-3 py-1 rounded-full bg-[#111827] border border-[#1F2937] text-xs font-mono tabular-nums text-[#F9FAFB] hover:border-[#06B6D4]/50 transition-colors whitespace-nowrap shrink-0"
          >
            {backendConnectionState === 'checking' ? (
              <>
                <RefreshCw className="w-3 h-3 text-[#06B6D4] animate-spin" />
                <span className="text-[#06B6D4]">Kiểm tra :8000...</span>
              </>
            ) : backendConnectionState === 'offline_demo' ? (
              <>
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                <span className="text-amber-400">Backend: Offline (Mô phỏng)</span>
              </>
            ) : backendConnectionState === 'unauthorized' ? (
              <>
                <KeyRound className="w-3 h-3 text-amber-400" />
                <span className="text-amber-400">Cần mã truy cập</span>
              </>
            ) : (
              <>
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span className="text-emerald-400 font-semibold">Backend Live</span>
                <span className="text-[#334155]">/</span>
                <span className="text-[#9CA3AF]">{systemStatus?.device || 'CPU'} · YOLO11</span>
              </>
            )}
          </button>

          {pathname !== '/monitor' && (
            <Link
              href="/monitor"
              className="h-8 px-3.5 rounded-lg bg-[#06B6D4] hover:bg-[#06B6D4]/90 text-[#0B0F19] font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 shadow-xs"
            >
              <span>Vào Giám Sát</span>
            </Link>
          )}

          <button
            type="button"
            aria-label={mobileMenuOpen ? 'Đóng menu điều hướng' : 'Mở menu điều hướng'}
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="xl:hidden p-2 rounded-lg bg-[#1E293B] text-[#F9FAFB] border border-[#1F2937]"
          >
            {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Optional Offline Backend Warning Banner */}
      {backendConnectionState === 'offline_demo' && (
        <div className="bg-[#F59E0B]/15 border-b border-[#F59E0B]/40 px-4 py-2 text-xs text-[#F59E0B] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Chưa kết nối máy chủ AI (localhost:8000). Đang chạy chế độ mô phỏng Telemetry trên trình duyệt.
            </span>
          </div>
          <button
            type="button"
            onClick={handleRefreshStatus}
            className="underline font-medium hover:text-[#F9FAFB] ml-4 whitespace-nowrap cursor-pointer flex items-center gap-1"
          >
            <RefreshCw className="w-3 h-3 inline" />
            <span>Kết nối lại</span>
          </button>
        </div>
      )}

      {/* Access code prompt: backend is up but rejected the (missing) token */}
      {backendConnectionState === 'unauthorized' && (
        <form
          onSubmit={handleSubmitAccessCode}
          className="bg-[#F59E0B]/15 border-b border-[#F59E0B]/40 px-4 py-2 text-xs text-[#F59E0B] flex flex-wrap items-center gap-x-3 gap-y-2"
        >
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 shrink-0" />
            <label htmlFor="access-code">
              Máy chủ AI yêu cầu mã truy cập (API_TOKEN trong backend/.env hoặc mã in ra khi khởi động).
            </label>
          </div>
          <div className="flex items-center gap-2">
            <input
              id="access-code"
              type="password"
              autoComplete="off"
              value={accessCode}
              onChange={(e) => setAccessCode(e.target.value)}
              placeholder="Nhập mã truy cập"
              className="h-7 w-56 rounded-md bg-[#0B0F19] border border-[#F59E0B]/40 px-2 font-mono text-[#F9FAFB] placeholder:text-[#64748B] focus-visible:outline-2 focus-visible:outline-[#06B6D4]"
            />
            <button
              type="submit"
              disabled={!accessCode.trim()}
              className="h-7 px-3 rounded-md bg-[#06B6D4] text-[#0B0F19] font-bold disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
            >
              Kết nối
            </button>
          </div>
        </form>
      )}

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="xl:hidden bg-[#111827] border-b border-[#1F2937] px-4 py-3 space-y-2">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {NAV_LINKS.map((item) => {
              const isActive =
                item.href === '/'
                  ? pathname === '/'
                  : pathname === item.href || pathname.startsWith(item.href + '/');
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className={`px-3 py-2 rounded text-xs font-medium transition-colors ${
                    isActive
                      ? 'bg-[#1E293B] text-[#06B6D4] border border-[#06B6D4]/40'
                      : 'text-[#9CA3AF] hover:text-[#F9FAFB] bg-[#0B0F19]/60'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
