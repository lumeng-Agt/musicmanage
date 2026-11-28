import { useState, type DragEvent } from 'react';
import { ArrowUpRight, Music4, Sigma } from 'lucide-react';
import { SCENE_BY_ID, type SceneBucket, type TargetPlaylist } from '@musicmanage/shared';
import { cn, ENERGY_LABEL, SCENE_HEX, sceneVars } from '@/lib/utils';
import { EnergyMeter } from '@/components/ui/EnergyMeter';

/**
 * 五个场景卡：主看板的视觉主角。
 * 每张卡既是统计单元，也是拖拽落点（把曲目拖进卡片即改判）。
 */
export function SceneCard({
  bucket,
  active,
  share,
  onSelect,
  onDropTracks,
}: {
  bucket: SceneBucket;
  active: boolean;
  share: number;
  onSelect: () => void;
  onDropTracks: (target: TargetPlaylist) => void;
}) {
  const scene = SCENE_BY_ID[bucket.id];
  const [dragOver, setDragOver] = useState(false);

  const handleDragOver = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes('application/x-songline-tracks')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDragOver(true);
  };

  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragOver(false);
    const raw = event.dataTransfer.getData('application/x-songline-tracks');
    if (!raw) return;
    try {
      const ids = JSON.parse(raw) as string[];
      if (ids.length > 0) onDropTracks(bucket.id);
    } catch {
      /* 非本应用的拖拽，忽略 */
    }
  };

  return (
    <button
      type="button"
      onClick={onSelect}
      onDragOver={handleDragOver}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      style={sceneVars(SCENE_HEX[bucket.id])}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-[12px] border bg-surface p-4 text-left',
        'transition-[border-color,background-color,box-shadow,transform] duration-200',
        'hover:border-line-strong hover:bg-raised/60',
        active && 'border-line-strong bg-raised/70 ring-1 ring-white/10',
        dragOver && 'drag-over scale-[1.012] border-transparent',
      )}
    >
      {/* 场景色只作为一条顶部信号线，不铺满卡片 */}
      <span
        className="absolute inset-x-0 top-0 h-[2px] opacity-70 transition-opacity group-hover:opacity-100"
        style={{ background: scene.accent }}
      />

      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              className="text-[13px] leading-none"
              style={{ color: scene.accent }}
              aria-hidden
            >
              {scene.glyph}
            </span>
            <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-ink">
              {scene.name}
            </span>
          </div>
          <div className="mt-1 font-mono text-[9.5px] tracking-[0.1em] text-ink-4 uppercase">
            {scene.en}
          </div>
        </div>
        <ArrowUpRight
          size={13}
          strokeWidth={2}
          className="mt-0.5 text-ink-4 opacity-0 transition-opacity group-hover:opacity-100"
        />
      </div>

      {/* 数字是卡片的主角 */}
      <div className="mt-3.5 flex items-end justify-between">
        <span className="text-[30px] leading-none font-semibold tracking-[-0.03em] text-ink tnum">
          {bucket.total}
        </span>
        <span className="font-mono text-[11px] text-ink-4 tnum">{share}%</span>
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <EnergyMeter value={bucket.total > 0 ? (Math.round(bucket.avgEnergy) as 1 | 2 | 3 | 4 | 5) : undefined} />
        <span className="text-[11px] text-ink-4">
          {bucket.total > 0 ? `均 ${bucket.avgEnergy.toFixed(1)}` : '无'}
        </span>
      </div>

      <div className="mt-3 flex items-center gap-3 border-t border-line pt-2.5 text-[10.5px] text-ink-4">
        <span className="inline-flex items-center gap-1">
          <Sigma size={10} strokeWidth={2.2} />
          <span className="tnum">{ENERGY_LABEL[(Math.round(bucket.avgEnergy) || 3) as 1 | 2 | 3 | 4 | 5]}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <Music4 size={10} strokeWidth={2.2} />
          <span className="tnum">{bucket.instrumentals}</span> 纯器乐
        </span>
        {bucket.needsReview > 0 ? (
          <span className="ml-auto inline-flex items-center gap-1 font-medium text-hype">
            <span className="size-[4px] rounded-full bg-hype" />
            <span className="tnum">{bucket.needsReview}</span> 待复核
          </span>
        ) : null}
      </div>
    </button>
  );
}
