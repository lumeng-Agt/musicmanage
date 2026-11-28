import {
  AudioLines,
  BadgeCheck,
  Layers,
  ListMusic,
  ScanSearch,
  Settings2,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { LibraryStats, ViewId } from '@musicmanage/shared';
import { cn } from '@/lib/utils';
import { SectionLabel } from '@/components/ui/Badge';

const NAV: Array<{ id: ViewId; label: string; icon: typeof Layers; phase?: number }> = [
  { id: 'playlists', label: '我的歌单', icon: ListMusic },
  { id: 'library', label: '曲库', icon: ListMusic },
  { id: 'board', label: '场景分析', icon: Layers },
  { id: 'import', label: '导入 / 导出', icon: Upload },
  { id: 'platforms', label: '平台账号', icon: AudioLines },
  { id: 'settings', label: '设置', icon: Settings2 },
  { id: 'tools', label: '任务 / 备份 / 评测', icon: BadgeCheck },
];

export function Sidebar({
  view,
  onNavigate,
  stats,
  online,
  lowConfidence,
  aiConfigured,
  onReviewLow,
}: {
  view: ViewId;
  onNavigate: (view: ViewId) => void;
  stats: LibraryStats | null;
  online: boolean;
  lowConfidence: number;
  aiConfigured: boolean;
  onReviewLow: () => void;
}) {
  return (
    <aside className="flex w-[236px] shrink-0 flex-col border-r border-line bg-base/60">
      {/* 品牌 */}
      <div className="flex h-[60px] items-center gap-2.5 px-5">
        <div className="flex size-7 items-center justify-center rounded-[8px] border border-line-strong bg-raised">
          <AudioLines size={15} strokeWidth={2} className="text-midnight" />
        </div>
        <div className="min-w-0">
          <div className="text-[13.5px] leading-tight font-semibold tracking-[-0.01em] text-ink">
            Songline
          </div>
          <div className="font-mono text-[9.5px] tracking-[0.1em] text-ink-4 uppercase">
            Local-first
          </div>
        </div>
      </div>

      <nav className="flex flex-col gap-0.5 px-3 pt-2">
        {NAV.map((item) => {
          const active = view === item.id;
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'group relative flex h-8 items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] font-medium',
                'transition-colors duration-150',
                active
                  ? 'bg-white/[0.06] text-ink'
                  : 'text-ink-3 hover:bg-white/[0.03] hover:text-ink-2',
              )}
            >
              {active ? (
                <span className="absolute top-1/2 left-0 h-4 w-[2px] -translate-y-1/2 rounded-full bg-midnight" />
              ) : null}
              <Icon size={15} strokeWidth={1.9} className="shrink-0" />
              {item.label}
              {item.id === 'platforms' ? (
                <span className="ml-auto font-mono text-[9.5px] text-ink-4">2</span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="hairline mx-3 my-3" />

      {/* 复核提示：把「低置信度需人工过一遍」做成常驻入口 */}
      <div className="px-3">
        <SectionLabel className="px-2 pb-2">待办</SectionLabel>
        <button
          type="button"
          onClick={onReviewLow}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-[9px] border px-2.5 py-2.5 text-left transition-colors',
            lowConfidence > 0
              ? 'border-hype/25 bg-hype/[0.07] hover:bg-hype/[0.11]'
              : 'border-line bg-white/[0.02] hover:bg-white/[0.04]',
          )}
        >
          <ScanSearch
            size={15}
            strokeWidth={1.9}
            className={lowConfidence > 0 ? 'text-hype' : 'text-ink-4'}
          />
          <span className="min-w-0 flex-1">
            <span className="block text-[12.5px] font-medium text-ink">人工复核</span>
            <span className="block text-[11px] text-ink-4">
              {lowConfidence > 0 ? `${lowConfidence} 首待人工确认` : '暂无待复核'}
            </span>
          </span>
          {lowConfidence > 0 ? (
            <span className="rounded-full bg-hype/20 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-hype tnum">
              {lowConfidence}
            </span>
          ) : (
            <BadgeCheck size={15} className="text-positive/70" />
          )}
        </button>
      </div>

      <div className="mt-auto px-3 pb-3">
        <div className="rounded-[9px] border border-line bg-surface/60 p-3">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] tracking-[0.1em] text-ink-4 uppercase">
              曲库
            </span>
            <span className="font-mono text-[12px] text-ink-2 tnum">{stats?.total ?? 0}</span>
          </div>
          <div className="mt-2 flex gap-[3px]">
            {stats?.buckets.map((bucket) => {
              const share = stats.total > 0 ? (bucket.total / stats.total) * 100 : 0;
              const colors: Record<string, string> = {
                focus: 'bg-focus',
                midnight: 'bg-midnight',
                daily: 'bg-daily',
                hype: 'bg-hype',
                quirky: 'bg-quirky',
              };
              return (
                <span
                  key={bucket.id}
                  className={cn('h-[3px] rounded-full', colors[bucket.id])}
                  style={{ width: `${Math.max(share, 2)}%`, opacity: share > 0 ? 0.85 : 0.25 }}
                  title={`${bucket.id}: ${bucket.total}`}
                />
              );
            })}
          </div>
          <div className="mt-2.5 flex items-center gap-1.5">
            <span
              className={cn(
                'size-[5px] rounded-full',
                online ? 'bg-positive' : 'bg-danger',
              )}
            />
            <span className="text-[10.5px] text-ink-4">
              {online ? '本地服务已连接' : '本地服务未连接'}
            </span>
          </div>
        </div>

        <div className="mt-3 flex items-center gap-2 px-1">
          <Sparkles size={12} className={aiConfigured ? 'text-positive/80' : 'text-ink-4'} />
          <span className="text-[10.5px] leading-tight text-ink-4">
            {aiConfigured ? 'AI 接口已配置' : 'AI 接口未配置'}
          </span>
        </div>
      </div>
    </aside>
  );
}
