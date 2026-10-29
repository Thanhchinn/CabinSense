import Link from 'next/link';
import { FlaskConical } from 'lucide-react';

/** Shown instead of a simulated page when the app runs in real-monitoring mode (DEMO off). */
export default function DemoOnlyNotice({ feature, reason }: { feature: string; reason: string }) {
  return (
    <main className="flex-1 bg-[#0B0F19] flex items-center justify-center px-4 py-12">
      <div className="max-w-lg w-full bg-[#111827] border border-[#1F2937] rounded-xl p-6 space-y-4 text-center">
        <div className="w-12 h-12 mx-auto rounded-full bg-[#1E293B] border border-[#334155] flex items-center justify-center text-[#9CA3AF]">
          <FlaskConical className="w-6 h-6" />
        </div>
        <h1 className="text-base font-semibold text-[#F9FAFB]">{feature} chưa khả dụng ở chế độ giám sát thật</h1>
        <p className="text-sm text-[#9CA3AF]">{reason}</p>
        <p className="text-xs text-[#64748B]">
          Chỉ bật NEXT_PUBLIC_DEMO_MODE=true (frontend) và DEMO_MODE=true (backend) khi trình diễn.
        </p>
        <Link
          href="/monitor"
          className="inline-flex h-9 px-4 rounded-lg bg-[#06B6D4] text-[#0B0F19] font-semibold text-xs items-center"
        >
          Về trang Giám sát
        </Link>
      </div>
    </main>
  );
}
