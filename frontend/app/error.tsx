'use client';

import React from 'react';
import Link from 'next/link';
import { AlertTriangle, RotateCcw, Home } from 'lucide-react';

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex-1 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-[#111827] border border-rose-500/30 rounded-2xl p-6 shadow-xl space-y-5 text-center">
        <div className="w-12 h-12 rounded-full bg-rose-500/10 border border-rose-500/20 text-rose-400 mx-auto flex items-center justify-center">
          <AlertTriangle className="w-6 h-6" />
        </div>

        <div className="space-y-2">
          <h2 className="text-lg font-bold text-[#F9FAFB]">Đã xảy ra lỗi giao diện</h2>
          <p className="text-xs text-[#9CA3AF] leading-relaxed">
            {error.message || 'Không thể hiển thị trang do sự cố kết nối hoặc dữ liệu không hợp lệ.'}
          </p>
          {error.digest && (
            <p className="text-[11px] font-mono text-[#64748B]">Mã lỗi: {error.digest}</p>
          )}
        </div>

        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="flex items-center gap-2 px-4 py-2 bg-[#06B6D4] hover:bg-[#0891B2] text-[#0B0F19] font-medium text-xs rounded-lg transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            Thử lại
          </button>
          <Link
            href="/monitor"
            className="flex items-center gap-2 px-4 py-2 bg-[#1F2937] hover:bg-[#374151] text-[#E5E7EB] font-medium text-xs rounded-lg transition-colors"
          >
            <Home className="w-4 h-4" />
            Về buồng lái
          </Link>
        </div>
      </div>
    </div>
  );
}
