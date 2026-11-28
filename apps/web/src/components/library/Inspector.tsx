import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Globe, RotateCcw, Sparkles, X } from 'lucide-react';
import {
  mapScene,
  SCENE_BY_ID,
  type SongItem,
  type Settings,
  type TargetPlaylist,
  type VocalDensity,
  type EnergyLevel,
} from '@musicmanage/shared';
import { cn, CONFIDENCE_META, formatDuration, LANGUAGE_META, PLATFORM_META, SCENE_HEX } from '@/lib/utils';
import { Button, IconButton } from '@/components/ui/Button';
import { Chip, SectionLabel } from '@/components/ui/Badge';
import { EnergyMeter } from '@/components/ui/EnergyMeter';
import { ScenePicker } from './TrackRow';
import { EvidencePanel } from './EvidencePanel';
import { ReviewControls } from './ReviewControls';

/**
 * 右侧详情面板：人工复核的主战场。
 * 改动听感字段 -> 立刻显示规则会把这首歌判到哪，用户再去「应用」。
 */
export function Inspector({
  song,
  onClose,
  onPatch,
  onAssign,
  onReview,
  reviewing,
  onNext, onPrevious, onUndo, preferences,
}: {
  song: SongItem | null;
  preferences?: Settings['preferences'];
  onClose: () => void;
  onPatch: (id: string, patch: Partial<SongItem>) => Promise<SongItem | null>;
  onAssign: (ids: string[], target: TargetPlaylist | null) => void;
  /** Phase 2.5：单首联网复核 */
  onReview?: (songId: string) => void;
  reviewing?: boolean;
  onNext?: () => void; onPrevious?: () => void; onUndo?: () => Promise<void>;
}) {
  const [draft, setDraft] = useState({
    energy: song?.energy,
    vocal: song?.vocal_density,
    experimental: song?.is_experimental ?? false,
  });

  useEffect(() => {
    setDraft({
      energy: song?.energy,
      vocal: song?.vocal_density,
      experimental: song?.is_experimental ?? false,
    });
  }, [song?.id, song?.energy, song?.vocal_density, song?.is_experimental]);

  const preview = useMemo(() => {
    if (!song) return null;
    const candidate = {
      energy: draft.energy,
      vocal_density: draft.vocal,
      is_experimental: draft.experimental,
    };
    if (!draft.energy && !draft.experimental) return null;
    return `规则预览：${mapScene(candidate, preferences)}`;
  }, [song, draft, preferences]);

  const dirty =
    song &&
    (draft.energy !== song.energy ||
      draft.vocal !== song.vocal_density ||
      draft.experimental !== (song.is_experimental ?? false));

  if (!song) return null;

  const scene = song.target_playlist ? SCENE_BY_ID[song.target_playlist] : null;
  const platform = PLATFORM_META[song.platform];
  const confidence = song.confidence ? CONFIDENCE_META[song.confidence] : null;
  const language = song.language ? LANGUAGE_META[song.language] : null;

  const applyDraft = async () => {
    const patch: Partial<SongItem> = {
      energy: draft.energy,
      vocal_density: draft.vocal,
      is_experimental: draft.experimental,
    };
    // 改完听感字段后，按同一套确定性规则重算归类，避免字段与归属不一致
    if (draft.energy || draft.experimental) {
      patch.target_playlist = mapScene({
        energy: draft.energy,
        vocal_density: draft.vocal,
        is_experimental: draft.experimental,
      }, preferences);
    }
    await onPatch(song.id, patch);
  };

  return (
    <aside
      className="animate-fade flex w-[352px] shrink-0 flex-col border-l border-line bg-surface/70"
      aria-label="曲目详情"
    >
      <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
        <div className="min-w-0">
          <SectionLabel>曲目详情</SectionLabel>
          <h2 className="mt-1 flex items-center gap-1.5 truncate text-[14px] font-semibold text-ink">
            <span className="truncate">{song.title}</span>
            {song.webReviewed ? (
              <span
                title="已联网复核，点开下方证据可查看依据"
                className="shrink-0 rounded-[3px] border border-ink-4/35 px-1 py-px text-[9px] font-medium text-ink-3"
              >
                已复核
              </span>
            ) : null}
          </h2>
          <p className="mt-0.5 truncate text-[11.5px] text-ink-3">
            {song.artist}
            {song.album ? ` · ${song.album}` : ''}
          </p>
        </div>
        <IconButton label="关闭详情" onClick={onClose}>
          <X size={15} strokeWidth={2} />
        </IconButton>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <ReviewControls song={song} onPatch={onPatch} onNext={onNext} onPrevious={onPrevious} onUndo={onUndo} />
        {/* 当前归属 */}
        <section className="border-b border-line px-4 py-3.5">
          <SectionLabel>当前归属</SectionLabel>
          <div className="mt-2 flex items-center justify-between gap-2">
            {scene ? (
              <div className="flex items-center gap-2">
                <span
                  className="flex size-7 items-center justify-center rounded-[7px] text-[13px]"
                  style={{ background: scene.accentSoft, color: scene.accent }}
                >
                  {scene.glyph}
                </span>
                <div>
                  <div className="text-[12.5px] font-medium text-ink">{scene.zh}</div>
                  <div className="font-mono text-[10px] text-ink-4">{scene.id}</div>
                </div>
              </div>
            ) : (
              <span className="text-[12px] text-ink-4">尚未归类</span>
            )}
            <ScenePicker
              value={song.target_playlist}
              onPick={(target) => onAssign([song.id], target)}
              onReset={() => onAssign([song.id], null)}
              align="end"
            />
          </div>
        </section>

        {/* 元信息 */}
        <section className="grid grid-cols-2 gap-y-3 border-b border-line px-4 py-3.5">
          <div>
            <SectionLabel>来源平台</SectionLabel>
            <div className="mt-1 flex items-center gap-1.5">
              <span
                className="rounded-[3px] border px-1 py-0.5 font-mono text-[9px] font-semibold"
                style={{ borderColor: `${platform.color}44`, color: platform.color }}
              >
                {platform.short}
              </span>
              <span className="text-[11.5px] text-ink-2">{platform.label}</span>
            </div>
          </div>
          <div>
            <SectionLabel>时长</SectionLabel>
            <div className="mt-1 text-[12px] text-ink-2 tnum">{formatDuration(song.durationMs)}</div>
          </div>
          <div>
            <SectionLabel>平台 ID</SectionLabel>
            <div className="mt-1 truncate font-mono text-[11px] text-ink-2">
              {song.platformTrackId ?? <span className="text-caution">缺失 · 无法写回</span>}
            </div>
          </div>
          <div>
            <SectionLabel>解析来源</SectionLabel>
            <div className="mt-1 text-[11.5px] text-ink-2">
              {song.analysisSource === 'manual'
                ? '人工改判'
                : song.analysisSource === 'mock'
                  ? '内置 Mock'
                  : song.analysisSource === 'ai'
                    ? 'AI 解析'
                    : '规则补齐'}
            </div>
          </div>
        </section>

        {/* AI 解析结果 */}
        <section className="border-b border-line px-4 py-3.5">
          <div className="flex items-center justify-between">
            <SectionLabel>听感解析</SectionLabel>
            {confidence ? (
              <span className={cn('inline-flex items-center gap-1 text-[10.5px]', confidence.tone)}>
                <span className={cn('size-[5px] rounded-full', confidence.dot)} />
                置信度{confidence.label}
              </span>
            ) : null}
          </div>

          <div className="mt-2 flex flex-wrap gap-1">
            {language ? <Chip>{language.label}</Chip> : null}
            {song.bpm_feel ? <Chip>{song.bpm_feel === 'slow' ? '慢速' : song.bpm_feel === 'fast' ? '快速' : '中速'}</Chip> : null}
            {song.sub_genre ? <Chip>{song.sub_genre}</Chip> : null}
            {song.is_experimental ? <Chip tone="accent">实验性</Chip> : null}
            {song.mood?.map((m) => <Chip key={m}>{m}</Chip>)}
          </div>

          {song.reason ? (
            <p className="mt-2.5 rounded-[7px] border border-line bg-inset/60 px-2.5 py-2 text-[11.5px] leading-relaxed text-ink-3">
              {song.reason}
            </p>
          ) : null}

          {song.errorMessage ? (
            <p className="mt-2 flex items-start gap-1.5 rounded-[7px] border border-danger/25 bg-danger/[0.07] px-2.5 py-2 text-[11.5px] leading-relaxed text-danger/90">
              <AlertTriangle size={12} strokeWidth={2.2} className="mt-0.5 shrink-0" />
              {song.errorMessage}
            </p>
          ) : null}
        </section>

        {/* 人工复核：改听感字段 */}
        <section className="border-b border-line px-4 py-3.5">
          <SectionLabel>人工复核</SectionLabel>

          <div className="mt-2.5 space-y-2.5">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11.5px] text-ink-2">能量</span>
                <span className="font-mono text-[10.5px] text-ink-4">{draft.energy ?? '未标注'}</span>
              </div>
              <div className="flex gap-1" style={{ color: scene ? SCENE_HEX[scene.id] : '#818cf8' }}>
                {([1, 2, 3, 4, 5] as EnergyLevel[]).map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => setDraft((d) => ({ ...d, energy: level }))}
                    aria-label={`能量 ${level}`}
                    aria-pressed={draft.energy === level}
                    className={cn(
                      'h-6 flex-1 rounded-[4px] border font-mono text-[10.5px] transition-colors',
                      draft.energy === level
                        ? 'border-transparent text-void'
                        : 'border-line text-ink-4 hover:border-line-strong hover:text-ink-2',
                    )}
                    style={
                      draft.energy === level
                        ? { background: scene ? SCENE_HEX[scene.id] : '#818cf8' }
                        : undefined
                    }
                  >
                    {level}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1.5 text-[11.5px] text-ink-2">人声密度</div>
              <div className="grid grid-cols-4 gap-1">
                {(['none', 'low', 'medium', 'high'] as VocalDensity[]).map((density) => (
                  <button
                    key={density}
                    type="button"
                    onClick={() => setDraft((d) => ({ ...d, vocal: density }))}
                    aria-pressed={draft.vocal === density}
                    className={cn(
                      'h-6 rounded-[4px] border text-[10.5px] transition-colors',
                      draft.vocal === density
                        ? 'border-line-focus bg-white/[0.1] text-ink'
                        : 'border-line text-ink-4 hover:border-line-strong hover:text-ink-2',
                    )}
                  >
                    {density === 'none' ? '无' : density === 'low' ? '少' : density === 'medium' ? '中' : '高'}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex cursor-pointer items-center justify-between rounded-[6px] border border-line px-2.5 py-2">
              <span className="text-[11.5px] text-ink-2">标记为实验性 / 异类</span>
              <input
                type="checkbox"
                checked={draft.experimental}
                onChange={(event) =>
                  setDraft((d) => ({ ...d, experimental: event.target.checked }))
                }
                className="size-3.5 accent-quirky"
              />
            </label>

            {preview ? (
              <div className="flex items-start gap-1.5 rounded-[6px] bg-inset/70 px-2.5 py-2">
                <Sparkles size={11} strokeWidth={2} className="mt-0.5 shrink-0 text-ink-4" />
                <p className="font-mono text-[10.5px] leading-relaxed text-ink-3">{preview}</p>
              </div>
            ) : null}
          </div>
        </section>

        {/* Phase 2.5：单首联网复核入口。低置信度或已复核过的曲目才显示 */}
        {onReview && (song.confidence === 'low' || song.webReviewed) ? (
          <section className="border-t border-line px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <SectionLabel>联网复核</SectionLabel>
                <p className="mt-1 text-[10.5px] leading-relaxed text-ink-4">
                  {song.webReviewed
                    ? '已采集过外部情报，可再次复核'
                    : '补充热评、歌词、标签等证据后重新判断'}
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                disabled={reviewing}
                onClick={() => onReview(song.id)}
                icon={<Globe size={12} strokeWidth={2} />}
              >
                {reviewing ? '复核中' : song.webReviewed ? '重新复核' : '联网复核'}
              </Button>
            </div>
          </section>
        ) : null}

        {/* Phase 2.5：联网复核证据 */}
        {song.evidence ? <EvidencePanel evidence={song.evidence} /> : null}
      </div>

      <footer className="flex items-center gap-2 border-t border-line px-4 py-3">
        <Button
          size="sm"
          variant="primary"
          icon={<Check size={13} strokeWidth={2.4} />}
          onClick={() => void applyDraft()}
          disabled={!dirty}
          block
        >
          应用并重算归类
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label="重置草稿"
          icon={<RotateCcw size={13} strokeWidth={2} />}
          onClick={() =>
            setDraft({
              energy: song.energy,
              vocal: song.vocal_density,
              experimental: song.is_experimental ?? false,
            })
          }
          disabled={!dirty}
        />
      </footer>
    </aside>
  );
}

/** 简版能量条，供表格内复用小尺寸 */
export { EnergyMeter };
