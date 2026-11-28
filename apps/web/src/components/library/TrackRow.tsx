import { memo, useState, type DragEvent } from 'react';
import { AlertTriangle, Check, GripVertical, MoveRight, Music2 } from 'lucide-react';
import {
  SCENE_BY_ID,
  type SongItem,
  type TargetPlaylist,
} from '@musicmanage/shared';
import {
  cn,
  CONFIDENCE_META,
  formatDuration,
  hueFor,
  initials,
  LANGUAGE_META,
  PLATFORM_META,
  SCENE_HEX,
} from '@/lib/utils';
import { EnergyMeter } from '@/components/ui/EnergyMeter';
import { Chip, Dot } from '@/components/ui/Badge';
import { Popover } from '@/components/ui/Modal';

export const DRAG_MIME = 'application/x-songline-tracks';

/** 曲目行的封面占位：用标题哈希生成稳定色相，保证每首歌的方块不重复 */
function CoverArt({ song, muted }: { song: SongItem; muted?: boolean }) {
  const hue = hueFor(song.title + song.artist);
  const scene = song.target_playlist;
  const accent = scene ? SCENE_HEX[scene] : '#78818f';
  return (
    <span
      className={cn(
        'relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-white/[0.06]',
        muted && 'opacity-60',
      )}
      style={{
        background: `linear-gradient(150deg, hsl(${hue} 32% 22%), hsl(${hue} 26% 12%))`,
      }}
      aria-hidden
    >
      <span className="font-mono text-[9.5px] font-medium text-white/55">
        {initials(song.title)}
      </span>
      <span
        className="absolute inset-x-0 bottom-0 h-[2px] opacity-80"
        style={{ background: accent }}
      />
    </span>
  );
}

/** 归类切换器：下拉里列出五张主歌单 + 交回规则 */
export function ScenePicker({
  value,
  onPick,
  onReset,
  align = 'start',
  compact,
}: {
  value?: TargetPlaylist;
  onPick: (target: TargetPlaylist) => void;
  onReset?: () => void;
  align?: 'start' | 'end';
  compact?: boolean;
}) {
  const current = value ? SCENE_BY_ID[value] : null;
  return (
    <Popover
      align={align}
      trigger={({ toggle }) => (
        <button
          type="button"
          onClick={toggle}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-[6px] border border-line bg-white/[0.02]',
            'whitespace-nowrap transition-colors duration-150 hover:border-line-strong hover:bg-white/[0.05]',
            compact ? 'h-6 px-1.5 text-[11px]' : 'h-7 px-2 text-[11.5px]',
          )}
        >
          {current ? (
            <>
              <span style={{ color: current.accent }} className="text-[11px] leading-none">
                {current.glyph}
              </span>
              <span className="font-medium text-ink">{current.name}</span>
            </>
          ) : (
            <span className="text-ink-4">未归类</span>
          )}
          <MoveRight size={11} strokeWidth={2} className="text-ink-4" />
        </button>
      )}
    >
      {({ close }) => (
        <div className="w-[164px]">
          {(['focus', 'midnight', 'daily', 'hype', 'quirky'] as TargetPlaylist[]).map((id) => {
            const scene = SCENE_BY_ID[id];
            const active = value === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  onPick(id);
                  close();
                }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-[12px]',
                  'transition-colors hover:bg-white/[0.06]',
                  active ? 'text-ink' : 'text-ink-2',
                )}
              >
                <span style={{ color: scene.accent }} className="w-3 text-center text-[11px]">
                  {scene.glyph}
                </span>
                {scene.name}
                {active ? <Check size={12} className="ml-auto text-ink-3" /> : null}
              </button>
            );
          })}
          {onReset ? (
            <>
              <div className="my-1 h-px bg-line" />
              <button
                type="button"
                onClick={() => {
                  onReset();
                  close();
                }}
                className="flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-[12px] text-ink-3 transition-colors hover:bg-white/[0.06] hover:text-ink-2"
              >
                <span className="w-3 text-center text-[11px]">↺</span>
                交回规则判定
              </button>
            </>
          ) : null}
        </div>
      )}
    </Popover>
  );
}

export const TrackRow = memo(function TrackRow({
  song,
  selected,
  onSelect,
  onAssign,
  onOpen,
  onDragStartTracks,
  draggable = true,
  showScene = true,
}: {
  song: SongItem;
  selected: boolean;
  onSelect: (id: string, event: React.MouseEvent) => void;
  onAssign: (ids: string[], target: TargetPlaylist | null) => void;
  onOpen: (song: SongItem) => void;
  onDragStartTracks: (ids: string[]) => string[];
  draggable?: boolean;
  showScene?: boolean;
}) {
  const [dragging, setDragging] = useState(false);
  const scene = song.target_playlist ? SCENE_BY_ID[song.target_playlist] : null;
  const platform = PLATFORM_META[song.platform];
  const language = song.language ? LANGUAGE_META[song.language] : null;
  const confidence = song.confidence ? CONFIDENCE_META[song.confidence] : null;

  const handleDragStart = (event: DragEvent<HTMLDivElement>) => {
    // 父级决定实际拖拽的集合：若该行已被选中，则整组一起走
    const ids = onDragStartTracks([song.id]);
    event.dataTransfer.setData(DRAG_MIME, JSON.stringify(ids));
    event.dataTransfer.effectAllowed = 'move';
    setDragging(true);
  };

  return (
    <div
      role="row"
      tabIndex={0}
      draggable={draggable}
      onDragStart={handleDragStart}
      onDragEnd={() => setDragging(false)}
      onClick={(event) => onSelect(song.id, event)}
      onDoubleClick={() => onOpen(song)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen(song);
        if (event.key === ' ') {
          event.preventDefault();
          onSelect(song.id, event as unknown as React.MouseEvent);
        }
      }}
      className={cn(
        'h-16 group row-hover grid cursor-default items-center gap-3 border-b border-line/60 px-4 py-2',
        'grid-cols-[16px_28px_minmax(0,2.2fr)_minmax(0,1.1fr)_88px_72px_60px_104px_96px]',
        'hover:bg-white/[0.028]',
        selected && 'bg-white/[0.045]',
        dragging && 'opacity-40',
        song.status === 'error' && 'bg-danger/[0.045]',
      )}
    >
      <GripVertical
        size={13}
        strokeWidth={2}
        className="cursor-grab text-ink-4 opacity-0 transition-opacity group-hover:opacity-60 active:cursor-grabbing"
        aria-hidden
      />

      <CoverArt song={song} muted={song.status === 'error'} />

      {/* 歌名 + 歌手 */}
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13px] font-medium text-ink">{song.title}</span>
          {song.status === 'error' ? (
            <AlertTriangle size={11} strokeWidth={2.2} className="shrink-0 text-danger" />
          ) : null}
          {song.is_experimental ? (
            <span
              className="shrink-0 rounded-[3px] border border-quirky/30 px-1 font-mono text-[8.5px] tracking-wider text-quirky uppercase"
              title="标记为实验性"
            >
              exp
            </span>
          ) : null}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 truncate text-[11.5px] text-ink-3">
          <span className="truncate">{song.artist}</span>
          {song.album ? (
            <>
              <span className="text-ink-4/60">·</span>
              <span className="truncate text-ink-4">{song.album}</span>
            </>
          ) : null}
        </div>
      </div>

      {/* 曲风 + 情绪 */}
      <div className="min-w-0">
        <div className="truncate text-[11.5px] text-ink-2">{song.sub_genre ?? '—'}</div>
        <div className="mt-0.5 truncate text-[10.5px] text-ink-4">
          {song.mood?.slice(0, 2).join(' · ') ?? ''}
        </div>
      </div>

      {/* 能量 */}
      <div className={cn('text-ink-2', scene ? '' : 'text-ink-4')} style={scene ? { color: scene.accent } : undefined}>
        <EnergyMeter value={song.energy} size="sm" showValue />
      </div>

      {/* 语种 */}
      <div>
        {language ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-ink-3">
            <span className="font-mono text-[10px] text-ink-4">{language.glyph}</span>
            {language.label}
          </span>
        ) : (
          <span className="text-[11px] text-ink-4">—</span>
        )}
      </div>

      {/* 置信度 */}
      <div>
        {confidence ? (
          <span className={cn('inline-flex items-center gap-1 text-[11px]', confidence.tone)}>
            <Dot className={confidence.dot} />
            {confidence.label}
          </span>
        ) : (
          <span className="text-[11px] text-ink-4">—</span>
        )}
      </div>

      {/* 来源平台 */}
      <div className="flex items-center gap-1.5">
        <span
          className="inline-flex h-[15px] items-center rounded-[3px] border px-1 font-mono text-[9px] font-semibold tracking-wide"
          style={{ borderColor: `${platform.color}44`, color: platform.color }}
          title={platform.label}
        >
          {song.sources && new Set(song.sources.map((s) => s.platform)).size > 1 ? 'NET+QQ' : platform.short}
        </span>
        <span className="font-mono text-[10.5px] text-ink-4 tnum">{formatDuration(song.durationMs)}</span>
      </div>

      {/* 归类 */}
      <div className="flex items-center justify-end">
        {showScene ? (
          <div onClick={(event) => event.stopPropagation()}>
            <ScenePicker
              value={song.target_playlist}
              onPick={(target) => onAssign([song.id], target)}
              onReset={() => onAssign([song.id], null)}
              align="end"
              compact
            />
          </div>
        ) : null}
      </div>
    </div>
  );
});

/** 空状态：明确告诉用户下一步该做什么 */
export function EmptyState({
  title,
  description,
  action,
  icon,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className="mb-3 flex size-11 items-center justify-center rounded-[11px] border border-line bg-surface text-ink-4">
        {icon ?? <Music2 size={18} strokeWidth={1.8} />}
      </div>
      <p className="text-[13.5px] font-medium text-ink-2">{title}</p>
      <p className="mt-1 max-w-[340px] text-[12px] leading-relaxed text-ink-4">{description}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/** 曲目表头：与 TrackRow 共用同一套列宽 */
export function TrackTableHeader({ showScene = true }: { showScene?: boolean }) {
  const cols = ['', '', '歌曲 / 歌手', '曲风', '能量', '语种', '置信度', '来源', ''];
  return (
    <div
      role="row"
      className={cn(
        'sticky top-0 z-10 grid items-center gap-3 border-b border-line bg-base/95 px-4 py-2 backdrop-blur',
        'grid-cols-[16px_28px_minmax(0,2.2fr)_minmax(0,1.1fr)_88px_72px_60px_104px_96px]',
      )}
    >
      {cols.slice(0, -1).map((col, index) => (
        <div
          key={index}
          className="font-mono text-[9.5px] tracking-[0.1em] text-ink-4 uppercase"
        >
          {col}
        </div>
      ))}
      {showScene ? (
        <div className="text-right font-mono text-[9.5px] tracking-[0.1em] text-ink-4 uppercase">
          归类
        </div>
      ) : null}
    </div>
  );
}

export function SceneTag({ id, small }: { id: TargetPlaylist; small?: boolean }) {
  const scene = SCENE_BY_ID[id];
  return (
    <Chip className={small ? 'h-5 px-1.5' : undefined}>
      <span style={{ color: scene.accent }}>{scene.glyph}</span>
      {scene.name}
    </Chip>
  );
}
