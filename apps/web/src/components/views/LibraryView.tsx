import { VirtualTracks } from '@/components/library/VirtualTracks';
import { useMemo } from 'react';
import { Download, FileJson, FileSpreadsheet, FileText, ListMusic } from 'lucide-react';
import {
  exportToCsv,
  exportToJson,
  exportToText,
  SCENES,
  type LibraryFilters,
  type SongItem,
  type TargetPlaylist,
} from '@musicmanage/shared';
import { cn, downloadFile, todayStamp } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { SectionLabel } from '@/components/ui/Badge';
import { FilterBar, SceneTabs } from '@/components/library/FilterBar';
import { EmptyState, TrackRow, TrackTableHeader } from '@/components/library/TrackRow';

/**
 * 曲库视图：全量浏览 + 批量操作 + 导出。
 * 导出跟随当前筛选结果，在浏览器端直接生成文件（不依赖服务端再查一次）。
 */
export function LibraryView({
  songs,
  filtered,
  filters,
  sceneFilter,
  selectedIds,
  onFiltersChange,
  onSceneFilterChange,
  onSelect,
  onSelectAll,
  onOpen,
  onAssign,
  onDragStartTracks,
  onBulkAssign,
  onBulkDelete,
  onClearSelection,
  onResetFilters,
}: {
  songs: SongItem[];
  filtered: SongItem[];
  filters: LibraryFilters;
  sceneFilter: TargetPlaylist | null;
  selectedIds: Set<string>;
  onFiltersChange: (patch: Partial<LibraryFilters>) => void;
  onSceneFilterChange: (scene: TargetPlaylist | null) => void;
  onSelect: (id: string, event: React.MouseEvent) => void;
  onSelectAll: () => void;
  onOpen: (song: SongItem) => void;
  onAssign: (ids: string[], target: TargetPlaylist | null) => void;
  onDragStartTracks: (ids: string[]) => string[];
  onBulkAssign: (target: TargetPlaylist) => void;
  onBulkDelete: () => void;
  onClearSelection: () => void;
  onResetFilters: () => void;
}) {
  const counts = useMemo(() => {
    const map = {} as Record<TargetPlaylist, number>;
    for (const scene of SCENES) {
      map[scene.id] = songs.filter((s) => s.target_playlist === scene.id).length;
    }
    return map;
  }, [songs]);

  const selectionSize = selectedIds.size;

  const exportFiltered = (format: 'txt' | 'csv' | 'json') => {
    const stamp = todayStamp();
    if (format === 'txt') {
      downloadFile(`songline-${stamp}.txt`, exportToText(filtered), 'text/plain');
      return;
    }
    if (format === 'csv') {
      downloadFile(`songline-${stamp}.csv`, `\uFEFF${exportToCsv(filtered)}`, 'text/csv');
      return;
    }
    downloadFile(`songline-${stamp}.json`, exportToJson(filtered), 'application/json');
  };

  const exportScene = (scene: TargetPlaylist) => {
    const rows = songs.filter((s) => s.target_playlist === scene);
    downloadFile(`songline-${scene}-${todayStamp()}.txt`, exportToText(rows), 'text/plain');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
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

      {/* 批量操作条：只有选中时才出现，避免常驻占位 */}
      {selectionSize > 0 ? (
        <div className="animate-rise mx-6 mb-2 flex flex-wrap items-center gap-2 rounded-[9px] border border-midnight/25 bg-midnight/[0.07] px-3 py-2">
          <span className="text-[12px] font-medium text-ink">
            已选 <span className="font-mono tnum">{selectionSize}</span> 首
          </span>
          <span className="mx-1 h-3.5 w-px bg-line-strong" />
          <span className="text-[11.5px] text-ink-3">批量归入</span>
          {SCENES.map((scene) => (
            <button
              key={scene.id}
              type="button"
              onClick={() => onBulkAssign(scene.id)}
              className="inline-flex h-6 items-center gap-1 rounded-[5px] border border-line px-1.5 text-[11px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
            >
              <span style={{ color: scene.accent }}>{scene.glyph}</span>
              {scene.name}
            </button>
          ))}
          <div className="ml-auto flex items-center gap-1.5">
            <Button size="sm" variant="danger" onClick={onBulkDelete}>
              从曲库移除
            </Button>
          </div>
        </div>
      ) : null}

      <div data-track-scroll className="mx-6 mb-2 flex min-h-0 flex-1 overflow-y-auto rounded-[10px] border border-line bg-surface/40">
        {filtered.length === 0 ? (
          <div className="flex flex-1 items-center justify-center">
            <EmptyState
              icon={<ListMusic size={18} strokeWidth={1.8} />}
              title="没有匹配的曲目"
              description="当前筛选条件下没有结果，试着放宽条件。"
              action={
                <Button size="sm" variant="ghost" onClick={onResetFilters}>
                  清除筛选
                </Button>
              }
            />
          </div>
        ) : (
          <div role="table" aria-label="曲库列表" className="w-full">
            <TrackTableHeader />
            <VirtualTracks songs={filtered}>{(song) => (
              <TrackRow
                key={song.id}
                song={song}
                selected={selectedIds.has(song.id)}
                onSelect={onSelect}
                onOpen={onOpen}
                onAssign={onAssign}
                onDragStartTracks={onDragStartTracks}
              />
            )}</VirtualTracks>
          </div>
        )}
      </div>

      {/* 导出区 */}
      <div className="shrink-0 border-t border-line px-6 py-3.5">
        <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
          <div className="min-w-0">
            <SectionLabel>导出当前筛选 · {filtered.length} 首</SectionLabel>
            <div className="mt-1.5 flex gap-2">
              <ExportButton onClick={() => exportFiltered('txt')} icon={<FileText size={13} />} label="纯文本" />
              <ExportButton onClick={() => exportFiltered('csv')} icon={<FileSpreadsheet size={13} />} label="CSV" />
              <ExportButton onClick={() => exportFiltered('json')} icon={<FileJson size={13} />} label="JSON" />
            </div>
          </div>

          <div className="h-9 w-px bg-line" />

          <div className="min-w-0">
            <SectionLabel>按场景导出 · 纯文本</SectionLabel>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {SCENES.map((scene) => (
                <button
                  key={scene.id}
                  type="button"
                  onClick={() => exportScene(scene.id)}
                  disabled={counts[scene.id] === 0}
                  className={cn(
                    'inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-line px-2 text-[11.5px]',
                    'text-ink-2 transition-colors hover:border-line-strong hover:bg-white/[0.04] hover:text-ink',
                    'disabled:pointer-events-none disabled:opacity-40',
                  )}
                >
                  <span style={{ color: scene.accent }}>{scene.glyph}</span>
                  {scene.name}
                  <span className="font-mono text-[10px] text-ink-4 tnum">{counts[scene.id] ?? 0}</span>
                  <Download size={11} strokeWidth={2} className="text-ink-4" />
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ExportButton({
  onClick,
  label,
  icon,
}: {
  onClick: () => void;
  label: string;
  icon: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-line bg-white/[0.02] px-2.5 text-[11.5px] text-ink-2 transition-colors hover:border-line-strong hover:bg-white/[0.05] hover:text-ink"
    >
      {icon}
      {label}
    </button>
  );
}
