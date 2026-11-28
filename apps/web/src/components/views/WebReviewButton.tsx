/**
 * Phase 2.5：一键联网复核按钮 + 独立进度条。
 *
 * 状态机与 AI 打标按钮保持一致（idle / running / done），
 * 但多一层考虑：**没配 AI Key 时不能点**，因为复核必须调模型；
 * 而 Last.fm / 搜索是可选的，没配只是少几个数据源，仍可运行。
 *
 * 按钮有三种形态：
 * 1. running —— 进度条
 * 2. 有待复核（count > 0）—— 「联网复核 N 首」
 * 3. 无待复核但有「查过仍是 low」（count === 0 && stillLow > 0）
 *    —— 「重查已复核的 N 首」。这条形态很重要：之前 count 为 0 就直接
 *    不渲染按钮，导致一批「查过但没查到有效信息」的曲目**没有任何入口可以重查**，
 *    哪怕采集逻辑后来升级了也救不回来。
 */
import { Globe, Loader2, RefreshCw, Square } from 'lucide-react';
import type { ReviewProgress } from '@/lib/api';

interface Props {
  /** 待复核数量（低置信度且未复核过） */
  count: number;
  /** 低置信度总数，用于说明「其中多少已复核过」 */
  total: number;
  /** 已复核过、但依然是 low 的曲目数 */
  stillLow: number;
  progress: ReviewProgress | null;
  aiReady: boolean;
  onRun: () => void;
  onRecheck: () => void;
  onCancel: () => void;
}

export function WebReviewButton({
  count,
  total,
  stillLow,
  progress,
  aiReady,
  onRun,
  onRecheck,
  onCancel,
}: Props) {
  const running = progress?.state === 'running';
  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.processed / progress.total) * 100))
      : 0;

  // 既没有待复核、也没有可重查的，才彻底隐藏
  if (count === 0 && stillLow === 0 && !running) return null;

  if (running && progress) {
    return (
      <div className="min-w-[210px] rounded-[8px] border border-line bg-surface/80 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <Loader2 size={13} strokeWidth={2.2} className="animate-spin text-ink-3" />
          <span className="text-[11.5px] font-medium text-ink-2 tnum">
            {progress.processed}/{progress.total}
          </span>
          <span className="flex-1 truncate text-[11px] text-ink-4">
            {progress.currentTitle ?? progress.message}
          </span>
          <button
            type="button"
            onClick={onCancel}
            aria-label="停止联网复核"
            className="rounded p-0.5 text-ink-4 transition-colors hover:bg-white/[0.06] hover:text-ink-2"
          >
            <Square size={10} strokeWidth={2.5} />
          </button>
        </div>
        <div className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-line">
          <div
            className="h-full rounded-full bg-ink-3 transition-[width] duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    );
  }

  // 无待复核，但有「查过仍 low」的：给一个明确的重查入口
  if (count === 0 && stillLow > 0) {
    return (
      <button
        type="button"
        onClick={onRecheck}
        disabled={!aiReady}
        title={
          aiReady
            ? '这些曲目之前查过仍无把握。若刚补配了 Last.fm 或搜索源，可重查一遍'
            : '联网复核需要调用 AI，请先在设置页配置 API Key'
        }
        className="group inline-flex items-center gap-2 rounded-[8px] border border-line bg-surface/70 px-3 py-1.5 transition-colors hover:border-ink-4/40 hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50"
      >
        <RefreshCw size={12.5} strokeWidth={2} className="text-ink-3" />
        <span className="text-[12px] font-medium text-ink-2">
          重查已复核的 <span className="tnum">{stillLow}</span> 首
        </span>
        <span className="text-[10.5px] text-ink-4">（仍无把握）</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onRun}
      disabled={!aiReady}
      title={
        aiReady
          ? '采集热评、歌词、Last.fm 标签与搜索摘要，让 AI 重新判断'
          : '联网复核需要调用 AI，请先在设置页配置 API Key'
      }
      className="group inline-flex items-center gap-2 rounded-[8px] border border-line bg-surface/70 px-3 py-1.5 transition-colors hover:border-ink-4/40 hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Globe size={13} strokeWidth={2} className="text-ink-3" />
      <span className="text-[12px] font-medium text-ink">
        联网复核 <span className="tnum">{count}</span> 首
      </span>
      {count < total ? (
        <span className="text-[10.5px] text-ink-4">（已查 {total - count}）</span>
      ) : null}
    </button>
  );
}
