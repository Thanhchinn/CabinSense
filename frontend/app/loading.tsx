export default function RootLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 py-6 space-y-6 animate-pulse"
    >
      {/* Top Banner Skeleton */}
      <div className="h-14 bg-[#111827] border border-[#1F2937] rounded-xl flex items-center justify-between px-6">
        <div className="h-4 w-48 bg-[#1F2937] rounded" />
        <div className="flex gap-2">
          <div className="h-8 w-24 bg-[#1F2937] rounded-lg" />
          <div className="h-8 w-28 bg-[#1F2937] rounded-lg" />
        </div>
      </div>

      {/* Main Content Skeleton: Cockpit 8-4 Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Main View Area */}
        <div className="lg:col-span-8 space-y-4">
          <div className="aspect-video w-full bg-[#111827] border border-[#1F2937] rounded-2xl flex items-center justify-center">
            <div className="flex flex-col items-center gap-2">
              <div className="w-10 h-10 border-2 border-[#06B6D4] border-t-transparent rounded-full animate-spin" />
              <span className="text-xs font-mono text-[#9CA3AF]">Đang tải luồng telemetry...</span>
            </div>
          </div>
          <div className="h-12 bg-[#111827] border border-[#1F2937] rounded-xl" />
        </div>

        {/* Telemetry Sidebar */}
        <div className="lg:col-span-4 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="h-28 bg-[#111827] border border-[#1F2937] rounded-xl p-3" />
            <div className="h-28 bg-[#111827] border border-[#1F2937] rounded-xl p-3" />
            <div className="h-28 bg-[#111827] border border-[#1F2937] rounded-xl p-3" />
            <div className="h-28 bg-[#111827] border border-[#1F2937] rounded-xl p-3" />
          </div>
          <div className="h-44 bg-[#111827] border border-[#1F2937] rounded-xl" />
        </div>
      </div>
    </div>
  );
}
