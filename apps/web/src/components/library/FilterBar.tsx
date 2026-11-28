import { useMemo } from 'react';
import { ChevronDown, Search, SlidersHorizontal, X } from 'lucide-react';
import {
  LANGUAGES,
  PLATFORMS,
  SCENES,
  type EnergyLevel,
  type LibraryFilters,
  type TargetPlaylist,
} from '@musicmanage/shared';
import { cn } from '@/lib/utils';
import { Popover } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Chip, SectionLabel } from '@/components/ui/Badge';

function FilterSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5 px-1 py-1.5">
      <SectionLabel className="px-1.5">{title}</SectionLabel>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}

export function FilterBar({
  filters,
  onChange,
  resultCount,
  totalCount,
  onClear,
  selectedCount,
  onSelectAll,
  onClearSelection,
}: {
  filters: LibraryFilters;
  onChange: (patch: Partial<LibraryFilters>) => void;
  resultCount: number;
  totalCount: number;
  onClear: () => void;
  selectedCount: number;
  onSelectAll: () => void;
  onClearSelection: () => void;
}) {
  const activeCount = useMemo(() => {
    let n = filters.scenes.length + filters.languages.length + filters.energies.length + filters.platforms.length;
    if (filters.onlyLowConfidence) n += 1;
    if (filters.onlyNeedsReview) n += 1;
    if (filters.search.trim()) n += 1;
    return n;
  }, [filters]);

  const toggle = <T,>(list: T[], value: T): T[] =>
    list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

  return (
    <div className="flex flex-wrap items-center gap-2 px-6 py-3">
      <Button size="sm" variant="surface" disabled={resultCount === 0} onClick={onSelectAll}>
        全选当前筛选（{resultCount} 首）
      </Button>
      {selectedCount > 0 && <>
        <span role="status" aria-label="已选曲目数量" className="text-xs text-ink-3">已选 {selectedCount} 首</span>
        <Button size="sm" variant="ghost" onClick={onClearSelection}>取消选择</Button>
      </>}
      {/* 搜索 */}
      <div className="relative min-w-[220px] flex-1 sm:max-w-[340px]">
        <Search
          size={14}
          strokeWidth={2}
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-4"
        />
        <input
          value={filters.search}
          onChange={(event) => onChange({ search: event.target.value })}
          aria-label="搜索歌名、歌手、专辑、曲风或个人标签"
          placeholder="搜索歌名 / 歌手 / 曲风 / 个人标签"
          className={cn(
            'h-8 w-full rounded-[7px] border border-line bg-inset pr-8 pl-8 text-[12.5px] text-ink',
            'placeholder:text-ink-4',
            'transition-colors duration-150 hover:border-line-strong',
            'focus:border-line-focus focus:outline-none',
          )}
        />
        {filters.search ? (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => onChange({ search: '' })}
            className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-ink-4 hover:text-ink"
          >
            <X size={12} strokeWidth={2.4} />
          </button>
        ) : null}
      </div>

      <button type="button" aria-pressed={filters.onlyNeedsReview ?? false} onClick={() => onChange({ onlyNeedsReview: !filters.onlyNeedsReview })} className="rounded border border-line px-2 py-1.5 text-xs text-ink-3">{filters.onlyNeedsReview ? '✓ ' : ''}人工未确认</button>

      {/* 低置信度：主流程里最高频的筛选，单独做成开关 */}
      <button
        type="button"
        aria-pressed={filters.onlyLowConfidence}
        onClick={() => onChange({ onlyLowConfidence: !filters.onlyLowConfidence })}
        className={cn(
          'inline-flex h-8 items-center gap-1.5 rounded-[7px] border px-2.5 text-[12px] font-medium',
          'transition-colors duration-150',
          filters.onlyLowConfidence
            ? 'border-hype/40 bg-hype/12 text-hype'
            : 'border-line bg-transparent text-ink-3 hover:border-line-strong hover:text-ink-2',
        )}
      >
        <span
          className={cn(
            'size-[5px] rounded-full',
            filters.onlyLowConfidence ? 'bg-hype' : 'bg-ink-4',
          )}
        />
        仅看低置信度
      </button>

      {/* 组合筛选 */}
      <Popover
        trigger={({ toggle: open }) => (
          <Button
            size="sm"
            variant={activeCount > 0 ? 'surface' : 'ghost'}
            onClick={open}
            icon={<SlidersHorizontal size={13.5} strokeWidth={1.9} />}
            trailing={<ChevronDown size={12} strokeWidth={2.2} className="text-ink-4" />}
          >
            筛选
            {activeCount > 0 ? (
              <span className="ml-0.5 rounded-full bg-midnight/25 px-1.5 font-mono text-[10px] text-midnight">
                {activeCount}
              </span>
            ) : null}
          </Button>
        )}
      >
        {() => (
          <div className="w-[268px]">
            <FilterSection title="场景">
              {SCENES.map((scene) => (
                <Chip
                  key={scene.id}
                  active={filters.scenes.includes(scene.id)}
                  onClick={() => onChange({ scenes: toggle(filters.scenes, scene.id) })}
                >
                  <span style={{ color: scene.accent }}>{scene.glyph}</span>
                  {scene.name}
                </Chip>
              ))}
            </FilterSection>

            <div className="mx-1 h-px bg-line" />

            <FilterSection title="能量">
              {([1, 2, 3, 4, 5] as EnergyLevel[]).map((energy) => (
                <Chip
                  key={energy}
                  active={filters.energies.includes(energy)}
                  onClick={() => onChange({ energies: toggle(filters.energies, energy) })}
                  className="min-w-[26px] justify-center font-mono"
                >
                  {energy}
                </Chip>
              ))}
            </FilterSection>

            <div className="mx-1 h-px bg-line" />

            <FilterSection title="语种">
              {LANGUAGES.map((lang) => (
                <Chip
                  key={lang.id}
                  active={filters.languages.includes(lang.id)}
                  onClick={() => onChange({ languages: toggle(filters.languages, lang.id) })}
                >
                  {lang.label}
                </Chip>
              ))}
            </FilterSection>

            <div className="mx-1 h-px bg-line" />

            <FilterSection title="来源">
              {PLATFORMS.map((platform) => (
                <Chip
                  key={platform.id}
                  active={filters.platforms.includes(platform.id)}
                  onClick={() => onChange({ platforms: toggle(filters.platforms, platform.id) })}
                >
                  {platform.name}
                </Chip>
              ))}
            </FilterSection>
          </div>
        )}
      </Popover>

      <div className="ml-auto flex items-center gap-2.5">
        <span className="font-mono text-[11px] text-ink-4 tnum">
          {resultCount === totalCount ? `${totalCount} 首` : `${resultCount} / ${totalCount}`}
        </span>
        {activeCount > 0 ? (
          <button
            type="button"
            onClick={onClear}
            className="text-[11.5px] text-ink-3 underline-offset-2 hover:text-ink hover:underline"
          >
            清除筛选
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** 场景快捷筛选条（看板下方） */
export function SceneTabs({
  value,
  onChange,
  counts,
  total,
}: {
  value: TargetPlaylist | null;
  onChange: (value: TargetPlaylist | null) => void;
  counts: Record<TargetPlaylist, number>;
  total: number;
}) {
  return (
    <div className="flex items-center gap-1 overflow-x-auto px-6 pb-1">
      <button
        type="button"
        onClick={() => onChange(null)}
        className={cn(
          'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium transition-colors',
          value === null ? 'bg-white/[0.08] text-ink' : 'text-ink-3 hover:text-ink-2',
        )}
      >
        全部
        <span className="font-mono text-[10px] text-ink-4 tnum">
          {total}
        </span>
      </button>
      {SCENES.map((scene) => (
        <button
          key={scene.id}
          type="button"
          onClick={() => onChange(scene.id)}
          className={cn(
            'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium transition-colors',
            value === scene.id ? 'bg-white/[0.08] text-ink' : 'text-ink-3 hover:text-ink-2',
          )}
        >
          <span style={{ color: scene.accent }}>{scene.glyph}</span>
          {scene.name}
          <span className="font-mono text-[10px] text-ink-4 tnum">{counts[scene.id] ?? 0}</span>
        </button>
      ))}
    </div>
  );
}
