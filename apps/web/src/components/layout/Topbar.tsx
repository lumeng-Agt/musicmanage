import { CloudDownload, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { Button, IconButton } from '@/components/ui/Button';
import type { TaggingProgress } from '@/lib/api';

export function Topbar({
  title,
  subtitle,
  onSync,
  onRefresh,
  onAnalyze,
  tagging,
  refreshing,
  right,
  showSceneActions = true,
}: {
  title: string;
  subtitle: string;
  onSync: () => void;
  onRefresh: () => void;
  onAnalyze: () => void;
  tagging: TaggingProgress | null;
  refreshing?: boolean;
  right?: React.ReactNode;
  showSceneActions?: boolean;
}) {
  const running = tagging?.state === 'running';
  const percent =
    tagging && tagging.total > 0 ? Math.round((tagging.processed / tagging.total) * 100) : 0;

  return (
    <header className="flex h-[60px] shrink-0 items-center justify-between gap-4 border-b border-line px-6">
      <div className="flex min-w-0 items-baseline gap-3">
        <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</h1>
        <span className="hidden truncate text-[12px] text-ink-4 lg:block">{subtitle}</span>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {right}

        {/* 运行中显示进度，而不是一个可以反复点的按钮 */}
        {running ? (
          <div
            className="flex items-center gap-2.5 rounded-[7px] border border-line bg-raised/60 px-2.5 py-1"
            role="status"
            aria-live="polite"
          >
            <Loader2 size={13} strokeWidth={2} className="animate-spin text-ink-3" />
            <div className="flex flex-col gap-1">
              <span className="font-mono text-[10.5px] text-ink-3">
                AI {tagging.processed}/{tagging.total} · {percent}%
              </span>
              <div className="h-[2px] w-[74px] overflow-hidden rounded-full bg-line">
                <div
                  className="h-full rounded-full bg-ink-2 transition-[width] duration-300"
                  style={{ width: `${percent}%` }}
                />
              </div>
            </div>
          </div>
        ) : showSceneActions ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<Sparkles size={13.5} strokeWidth={1.9} />}
            onClick={onAnalyze}
            title="用 AI 补齐听感字段（归类仍由规则决定）"
          >
            AI 解析
          </Button>
        ) : null}

        <IconButton label="刷新数据" onClick={onRefresh} disabled={refreshing}>
          <RefreshCw size={14.5} strokeWidth={1.9} className={refreshing ? 'animate-spin' : ''} />
        </IconButton>
        {showSceneActions && <><span className="mx-1 h-4 w-px bg-line" />
        <Button
          size="sm"
          variant="surface"
          icon={<CloudDownload size={13.5} strokeWidth={1.9} />}
          onClick={onSync}
        >
          同步到平台
        </Button></>}
      </div>
    </header>
  );
}
