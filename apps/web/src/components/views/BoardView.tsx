import { VirtualTracks } from '@/components/library/VirtualTracks';
import { useMemo, useState } from 'react';
import { ListMusic, ShieldCheck, Sparkles } from 'lucide-react';
import {
  SCENES,
  type LibraryFilters,
  type LibraryStats,
  type SongItem,
  type TargetPlaylist,
} from '@musicmanage/shared';
import { SceneCard } from '@/components/library/SceneCard';
import { FilterBar, SceneTabs } from '@/components/library/FilterBar';
import { EmptyState, TrackRow, TrackTableHeader } from '@/components/library/TrackRow';
import { Button } from '@/components/ui/Button';
import { WebReviewButton } from '@/components/views/WebReviewButton';
import type { ReviewCandidates, ReviewProgress } from '@/lib/api';

/**
 * 主看板：
 * 上方 5 张场景卡（占比 + 能量 + 待复核）是视觉主角，
 * 下方是可直接拖拽改判的曲目表。
 */
export function BoardView({
  songs,
  filtered,
  stats,
  filters,
  sceneFilter,
  selectedIds,
  onFiltersChange,
  onSceneFilterChange,
  onSelect,
  onSelectAll,
  onClearSelection,
  onOpen,
  onAssign,
  onDragStartTracks,
  onReviewLow,
  onWebReview,
  onRecheckWebReview,
  onCancelWebReview,
  reviewInfo,
  reviewing,
  onResetFilters,
  onGoImport,
}: {
  songs: SongItem[];
  filtered: SongItem[];
  stats: LibraryStats | null;
  filters: LibraryFilters;
  sceneFilter: TargetPlaylist | null;
  selectedIds: Set<string>;
  onFiltersChange: (patch: Partial<LibraryFilters>) => void;
  onSceneFilterChange: (scene: TargetPlaylist | null) => void;
  onSelect: (id: string, event: React.MouseEvent) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onOpen: (song: SongItem) => void;
  onAssign: (ids: string[], target: TargetPlaylist | null) => void;
  onDragStartTracks: (ids: string[]) => string[];
  onReviewLow: () => void;
  /** Phase 2.5：一键联网复核 */
  onWebReview: () => void;
  /** Phase 2.5：重查「已复核但仍是 low」的曲目 */
  onRecheckWebReview: () => void;
  onCancelWebReview: () => void;
  reviewInfo: ReviewCandidates | null;
  reviewing: ReviewProgress | null;
  onResetFilters: () => void;
  onGoImport: () => void;
}) {
  const [draggingIds, setDraggingIds] = useState<string[]>([]);

  const counts = useMemo(() => {
    const map = {} as Record<TargetPlaylist, number>;
    for (const scene of SCENES) {
      map[scene.id] = songs.filter((s) => s.target_playlist === scene.id).length;
    }
    return map;
  }, [songs]);

  const buckets = stats?.buckets ?? [];
  const total = stats?.total ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 顶部指标 + 场景卡 */}
      <div className="shrink-0 px-6 pt-5">
        <div className="flex items-end justify-between gap-4">
          <div className="flex items-baseline gap-3">
            <span className="text-[34px] leading-none font-semibold tracking-[-0.035em] text-ink tnum">
              {total}
            </span>
            <span className="text-[12.5px] text-ink-3">
              首待整理曲目
              <span className="mx-1.5 text-ink-4">·</span>
              <span className="tnum">{stats?.tagged ?? 0}</span> 已分类
              <span className="mx-1.5 text-ink-4">·</span>
              <span className="tnum">{stats?.needsReview ?? 0}</span> 待复核
            </span>
          </div>

          {stats && (stats.needsReview > 0 || reviewing?.state === 'running') ? (
            <div className="flex items-center gap-2">
              {/* Phase 2.5：一键联网复核，紧邻低置信度入口 */}
              <WebReviewButton
                count={reviewInfo?.count ?? 0}
                total={stats.lowConfidence}
                stillLow={reviewInfo?.stillLowAfterReview ?? 0}
                progress={reviewing}
                aiReady={reviewInfo?.aiReady ?? false}
                onRun={() => onWebReview()}
                onRecheck={onRecheckWebReview}
                onCancel={onCancelWebReview}
              />

              <button
                type="button"
                onClick={onReviewLow}
                className="group inline-flex items-center gap-2 rounded-[8px] border border-hype/25 bg-hype/[0.07] px-3 py-1.5 transition-colors hover:bg-hype/[0.12]"
              >
                <Sparkles size={13} strokeWidth={2} className="text-hype" />
                <span className="text-[12px] font-medium text-ink">
                  <span className="tnum">{stats.needsReview}</span> 首待人工确认
                </span>
                <span className="text-[11px] text-hype/80 transition-transform group-hover:translate-x-0.5">
                  →
                </span>
              </button>
            </div>
          ) : null}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 lg:grid-cols-3 xl:grid-cols-5">
          {SCENES.map((scene) => {
            const bucket = buckets.find((b) => b.id === scene.id);
            if (!bucket) return null;
            return (
              <SceneCard
                key={scene.id}
                bucket={bucket}
                active={sceneFilter === scene.id}
                share={total > 0 ? Math.round((bucket.total / total) * 100) : 0}
                onSelect={() => onSceneFilterChange(sceneFilter === scene.id ? null : scene.id)}
                onDropTracks={(target) => {
                  const ids = draggingIds.length > 0 ? draggingIds : [];
                  if (ids.length > 0) onAssign(ids, target);
                  setDraggingIds([]);
                }}
              />
            );
          })}
        </div>

        <div className="mt-4 flex items-center gap-2 rounded-[9px] border border-line bg-surface/50 px-3 py-2">
          <ShieldCheck size={13} strokeWidth={1.9} className="shrink-0 text-positive/80" />
          <p className="min-w-0 truncate text-[11.5px] text-ink-3">
            <span className="font-medium text-ink-2">只增不删</span>
            ：同步只会新建歌单并写入，不会删除或覆盖任何原歌单
          </p>
        </div>
      </div>

      {/* 曲目表 */}
      <div className="mt-1 flex min-h-0 flex-1 flex-col">
        <SceneTabs value={sceneFilter} onChange={onSceneFilterChange} counts={counts} total={songs.length} />
        <FilterBar
          filters={filters}
          onChange={onFiltersChange}
          resultCount={filtered.length}
          totalCount={songs.length}
          onClear={onResetFilters}
          selectedCount={selectedIds.size}
          onSelectAll={onSelectAll}
          onClearSelection={onClearSelection}
        />

        <div data-track-scroll className="mx-6 mb-4 min-h-0 flex-1 overflow-y-auto rounded-[10px] border border-line bg-surface/40">
          {filtered.length === 0 ? (
            <EmptyState
              icon={songs.length === 0 ? <ListMusic size={18} strokeWidth={1.8} /> : undefined}
              title={songs.length === 0 ? '曲库还是空的' : '没有符合筛选的曲目'}
              description={
                songs.length === 0
                  ? '导入歌单文本、CSV 或 JSON 开始整理，也可以在设置里恢复内置 Mock 数据试跑。'
                  : '放宽筛选条件，或者清除全部筛选再看一眼。'
              }
              action={
                songs.length === 0 ? (
                  <Button size="sm" variant="surface" onClick={onGoImport}>
                    去导入歌单
                  </Button>
                ) : (
                  <Button size="sm" variant="ghost" onClick={onResetFilters}>
                    清除筛选
                  </Button>
                )
              }
            />
          ) : (
            <div role="table" aria-label="曲目列表">
              <TrackTableHeader />
              <VirtualTracks songs={filtered}>{(song) => (
                <TrackRow
                  key={song.id}
                  song={song}
                  selected={selectedIds.has(song.id)}
                  onSelect={onSelect}
                  onOpen={onOpen}
                  onAssign={onAssign}
                  onDragStartTracks={(ids) => {
                    // 拖拽集合由 App 决定（已选中的行整组拖走），这里只记录用于落点
                    const group = onDragStartTracks(ids);
                    setDraggingIds(group);
                    return group;
                  }}
                />
              )}</VirtualTracks>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
