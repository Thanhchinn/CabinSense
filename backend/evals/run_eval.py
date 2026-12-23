"""
Golden-video evaluation CLI (also run by the quality gate with --eval). No LLM, no cost: CPU only.

    python evals/run_eval.py                       # all labeled clips in evals/golden/
    python evals/run_eval.py --clip 02_microsleep  # one clip
    python evals/run_eval.py --report evals/reports/latest.json --no-strict

Exit codes: 0 = targets met, 1 = targets missed (strict mode), 2 = invalid labels / missing video,
3 = no clip to evaluate (nothing was verified).
"""

import argparse
import json
import os
import sys
import threading

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

# A Windows console redirected to a file defaults to cp1252: keep Vietnamese output printable
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

from pydantic import ValidationError  # noqa: E402

from evals.golden import (  # noqa: E402
    GOLDEN_DIR,
    load_labels,
    load_model,
    load_phone,
    replay_clip,
    summarize,
    summary_to_dict,
)

# MVP acceptance targets from the production report (section 6.3)
DEFAULT_MIN_RECALL = 0.90
DEFAULT_MAX_FALSE_ALARMS_PER_HOUR = 1.0


def _fmt_recall(value: float | None) -> str:
    return "-" if value is None else f"{value * 100:.0f}%"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Đánh giá pipeline giám sát bằng video chuẩn")
    parser.add_argument("--golden-dir", default=GOLDEN_DIR)
    parser.add_argument("--clip", action="append", default=[], help="Chỉ chạy clip có tên chứa chuỗi này")
    parser.add_argument("--report", help="Ghi báo cáo JSON ra đường dẫn này")
    parser.add_argument("--min-recall", type=float, default=DEFAULT_MIN_RECALL)
    parser.add_argument("--max-false-alarms-per-hour", type=float, default=DEFAULT_MAX_FALSE_ALARMS_PER_HOUR)
    parser.add_argument("--no-strict", action="store_true", help="Chỉ báo cáo, không trả mã lỗi khi trượt mục tiêu")
    args = parser.parse_args(argv)

    try:
        labeled = load_labels(args.golden_dir)
    except (ValidationError, json.JSONDecodeError) as e:
        print(f"[Eval] File nhãn không hợp lệ:\n{e}")
        return 2

    if args.clip:
        labeled = [(lb, path) for lb, path in labeled if any(c in lb.video for c in args.clip)]
    missing = [path for _, path in labeled if not os.path.isfile(path)]
    if missing:
        print("[Eval] Thiếu video cho các nhãn sau:\n  " + "\n  ".join(missing))
        return 2
    if not labeled:
        print(f"[Eval] Không có clip nào trong {args.golden_dir} → CHƯA kiểm chứng (xem evals/golden/README.md).")
        return 3

    model = load_model()
    model_lock = threading.Lock()
    phone_detector = load_phone()
    results = []
    for label, path in labeled:
        print(f"[Eval] {label.video} ...", flush=True)
        result = replay_clip(label, path, model, model_lock, phone_detector)
        results.append(result)
        status = "OK" if not result.match.missed and not result.match.false_alarms else "LỖI"
        print(
            f"       {status}: {result.duration_sec:.1f}s, {result.frames_processed} khung, "
            f"phát hiện {[d.type for d in result.detected]}"
        )
        for exp in result.match.missed:
            print(f"       ✗ Bỏ sót {exp.type} lúc {exp.start_sec:.1f}s {exp.note}".rstrip())
        for fa in result.match.false_alarms:
            print(f"       ✗ Báo giả {fa.type} lúc {fa.start_sec:.1f}s")

    summary = summarize(results)
    print("\n=== KẾT QUẢ THEO LOẠI SỰ KIỆN ===")
    print(f"{'Loại':<14}{'Kỳ vọng':>9}{'Bắt được':>10}{'Recall':>8}{'Báo giả':>9}{'Trễ TB (s)':>12}")
    for event_type, stats in sorted(summary.per_type.items()):
        latency = f"{sum(stats.latencies) / len(stats.latencies):.2f}" if stats.latencies else "-"
        print(
            f"{event_type:<14}{stats.expected:>9}{stats.detected_ok:>10}{_fmt_recall(stats.recall):>8}"
            f"{stats.false_alarms:>9}{latency:>12}"
        )
    print(
        f"\nTổng: {summary.clips} clip, {summary.total_minutes:.1f} phút | recall {_fmt_recall(summary.overall_recall)} "
        f"(mục tiêu ≥ {args.min_recall * 100:.0f}%) | báo giả {summary.false_alarms} "
        f"= {summary.false_alarms_per_hour:.1f}/giờ (mục tiêu ≤ {args.max_false_alarms_per_hour:.1f})"
    )
    if summary.total_minutes < 60:
        print("Lưu ý: dưới 1 giờ video thì chỉ số báo giả/giờ chưa có ý nghĩa thống kê.")

    if args.report:
        os.makedirs(os.path.dirname(os.path.abspath(args.report)), exist_ok=True)
        with open(args.report, "w", encoding="utf-8") as f:
            json.dump(summary_to_dict(summary, results), f, ensure_ascii=False, indent=2)
        print(f"Báo cáo JSON: {args.report}")

    recall_ok = summary.overall_recall is None or summary.overall_recall >= args.min_recall
    false_alarm_ok = summary.false_alarms_per_hour <= args.max_false_alarms_per_hour
    if recall_ok and false_alarm_ok:
        print("✅ ĐẠT mục tiêu")
        return 0
    print("❌ CHƯA ĐẠT mục tiêu")
    return 0 if args.no_strict else 1


if __name__ == "__main__":
    sys.exit(main())
