import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CircleSlash,
  CloudUpload,
  ListPlus,
  Loader2,
  Lock,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { api, subscribeSse, type SyncProgress } from '@/lib/api';
import { SCENE_BY_ID, SCENES, sortPlaylist, groupRecordings, exportToText, type SongItem, type SyncPlan, type TargetPlaylist } from '@musicmanage/shared';
import { downloadFile } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { SectionLabel } from '@/components/ui/Badge';

type Platform = 'netease' | 'qq';

/**
 * 同步执行流 —— 安全护栏的落点。
 *
 * 铁律：任何写平台的动作都必须先看到 Dry Run 计划并二次确认。
 * 平台接通后按钮才可点；执行过程中展示实时进度，可随时中止。
 */
export function SyncDialog({
  open,
  onClose,
  platforms,
  onFinished,
  resumeJobId,
  initialPlatform,
  songs = [], songIds,
  targetPlaylistId,
}: {
  open: boolean;
  onClose: () => void;
  platforms: Array<{ platform: Platform; displayName: string; ready: boolean; loggedIn: boolean }>;
  onFinished: () => void;
  resumeJobId?: string;
  initialPlatform?: Platform;
  songs?: SongItem[]; songIds?: string[];
  targetPlaylistId?: string;
}) {
  const [plan, setPlan] = useState<SyncPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [platform, setPlatform] = useState<Platform>('netease');
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [starting, setStarting] = useState(false);
  const [sortPreset, setSortPreset] = useState<'original' | 'energy' | 'language' | 'arc'>('original');
  const [copyStatus, setCopyStatus] = useState('');
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [executedPlanId, setExecutedPlanId] = useState<string | null>(null);
  const finishedRef = useRef(onFinished);
  const executionStarted = useRef(false);
  finishedRef.current = onFinished;

  const usable = platforms.filter((p) => p.ready && p.loggedIn);
  const activePlatform = usable.find((p) => p.platform === platform);
  const platformReady = Boolean(activePlatform);
  const running = progress?.state === 'running';

  // 打开时拉取计划 + 当前进度
  useEffect(() => {
    if (!open) {
      setAcknowledged(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setAcknowledged(false);
    void api.syncProgress().catch(() => null).then(async (progressResult) => {
        if (progressResult?.state === 'running') return { planResult: null, progressResult };
        return { planResult: await api.syncPlan({ platform, choices, resumeJobId, songIds, sortPreset, targetPlaylistId }), progressResult: null };
      }).then(({planResult, progressResult}) => {
        if (cancelled) return;
        setPlan(planResult);
        setProgress(progressResult?.state === 'running' ? progressResult : null);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, platform, choices, resumeJobId, songIds, sortPreset, targetPlaylistId]);

  useEffect(() => { if (open) { executionStarted.current = false; setPlatform(initialPlatform ?? usable[0]?.platform ?? 'netease'); setChoices({}); } }, [open, initialPlatform]);

  // 执行期间订阅 SSE
  useEffect(() => {
    if (!open) return;
    let lastState = '';
    const unsubscribe = subscribeSse<SyncProgress>('/sync/stream', (next) => {
      if (next.state !== 'running' && lastState !== 'running' && !executionStarted.current) return;
      setProgress(next);
      if (next.state === 'failed' || next.state === 'cancelled') { setAcknowledged(false); }
      if (next.state === 'done' || next.state === 'failed' || next.state === 'cancelled') {
        if (lastState === 'running') finishedRef.current();
      }
      lastState = next.state;
    });
    return unsubscribe;
  }, [open]);

  const totals = useMemo(() => {
    if (!plan) return { playlists: 0, tracks: 0, skipped: 0 };
    return {
      playlists: plan.willCreate.filter((e) => e.action === 'create').length,
      tracks: plan.totalTracks,
      skipped: plan.skipped.length,
    };
  }, [plan]);

  const canExecute =
    platformReady && acknowledged && totals.tracks > 0 && !loading && !running && !starting && executedPlanId !== plan?.planId && !plan?.willCreate.some((e) => e.requiresTargetSelection);

  const handleExecute = useCallback(async () => {
    if (!activePlatform || !plan?.planId) return;
    setStarting(true);
    setError(null);
    try {
      executionStarted.current = true;
      await api.syncRun({ platform: activePlatform.platform, planId: plan.planId, confirmed: true });
      setExecutedPlanId(plan.planId);
      setAcknowledged(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setStarting(false);
    }
  }, [activePlatform, plan]);

  const handleCancel = useCallback(async () => {
    try {
      await api.syncCancel();
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  const percent =
    progress && progress.trackTotal > 0
      ? Math.round((progress.trackAdded / progress.trackTotal) * 100)
      : 0;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={running || progress?.state === 'done' ? '同步执行进度' : '同步执行计划 · Dry Run'}
      description={
        running
          ? '正在写入平台，请勿关闭窗口。可随时中止，已写入的曲目会保留。'
          : '以下是本次将对平台执行的全部操作。确认前不会写入任何内容。'
      }
      width="xl"
      footer={
        <>
          <span className="mr-auto flex items-center gap-1.5 text-[11px] text-ink-4">
            <Lock size={11} strokeWidth={2} />
            计划只包含「新建 + 追加」，不含任何删除
          </span>
          {running ? (
            <>
              <span className="mr-1 font-mono text-[11px] text-ink-3 tnum">
                {progress?.trackAdded ?? 0}/{progress?.trackTotal ?? 0} 首
              </span>
              <Button variant="danger" onClick={() => void handleCancel()} icon={<Square size={11} />}>
                中止同步
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose}>
                {progress?.state === 'done' ? '关闭' : '取消'}
              </Button>
              <Button
                variant="primary"
                disabled={!canExecute}
                onClick={() => void handleExecute()}
                title={
                  !platformReady
                    ? '请先在「平台账号」页登录一个平台'
                    : !acknowledged
                      ? '请先确认已理解执行计划'
                      : totals.tracks === 0
                        ? '没有可写入的曲目'
                        : undefined
                }
                icon={
                  starting ? (
                    <Loader2 size={13.5} className="animate-spin" />
                  ) : (
                    <CloudUpload size={13.5} strokeWidth={2} />
                  )
                }
              >
                {starting ? '启动中…' : '执行同步'}
              </Button>
            </>
          )}
        </>
      }
    >
      {!running && <div className="mb-4 space-y-3 text-xs">
        <label className="flex items-center gap-2">待添加曲目的排序<select aria-label="歌单排序预设" value={sortPreset} onChange={(e) => setSortPreset(e.target.value as typeof sortPreset)} className="rounded border border-line bg-inset p-1.5"><option value="original">保留原顺序</option><option value="energy">能量平滑上升</option><option value="language">语种分组，再按能量</option><option value="arc">热身 → 峰值 → 缓和</option></select></label>
        <p className="text-ink-4">预设决定新建或追加请求中的歌曲顺序；不会重排目标歌单已有的歌曲，平台实际展示顺序以平台结果为准。</p>
        <details open={!!error} className="rounded border border-line p-3"><summary className="cursor-pointer font-medium">复制 / 下载歌单文本（无需登录或 CLI）</summary>
          <p className="my-2 text-ink-3">可粘贴到支持文字导入的音乐客户端；各平台支持情况和限制以客户端为准。此操作不会调用平台写接口。</p>
          {SCENES.map((scene) => {
            const rows = sortPlaylist(groupRecordings(songs.filter((s) => s.target_playlist === scene.id && (!songIds || songIds.includes(s.id)))), sortPreset);
            if (!rows.length) return null;
            const text = exportToText(rows);
            return <div key={scene.id} className="my-2 space-y-1"><strong>{scene.zh} · {rows.length} 首</strong><textarea aria-label={`${scene.name}歌单文本`} readOnly value={text} className="h-20 w-full rounded border border-line bg-inset p-2" /><div className="flex gap-2"><Button size="sm" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopyStatus(`已复制${scene.name} ${rows.length}首`)).catch(() => setCopyStatus('剪贴板不可用，请在文本框内全选复制'))}>复制{scene.name}</Button><Button size="sm" onClick={() => downloadFile(`songline-${scene.id}.txt`, text, 'text/plain')}>下载文本</Button></div></div>;
          })}
          <p role="status">{copyStatus || (!songs.length ? '曲库尚无可导出的曲目' : '')}</p>
        </details>
      </div>}
      {loading ? (
        <div className="space-y-2 py-6">
          <div className="h-3 w-1/3 animate-pulse rounded bg-white/[0.06]" />
          <div className="h-20 animate-pulse rounded-[8px] bg-white/[0.04]" />
          <div className="h-3 w-1/4 animate-pulse rounded bg-white/[0.06]" />
        </div>
      ) : error ? (
        <div className="flex items-start gap-2 rounded-[8px] border border-danger/25 bg-danger/[0.07] px-3 py-2.5">
          <AlertTriangle size={14} className="mt-px shrink-0 text-danger" />
          <p className="text-[12px] text-danger/90">{error}</p>
        </div>
      ) : running ? (
        /* ---------------- 执行中：实时进度 ---------------- */
        <div className="space-y-4">
          <div className="rounded-[9px] border border-line bg-inset/50 px-4 py-3">
            <div className="flex items-baseline justify-between">
              <span className="text-[12px] text-ink-2">{progress?.message ?? '准备中…'}</span>
              <span className="font-mono text-[15px] font-semibold text-ink tnum">{percent}%</span>
            </div>
            <div className="mt-2 h-[3px] overflow-hidden rounded-full bg-line">
              <div
                className="h-full rounded-full bg-midnight transition-[width] duration-500"
                style={{ width: `${percent}%` }}
              />
            </div>
            {progress ? (
              <div className="mt-2 flex gap-4 font-mono text-[10.5px] text-ink-4 tnum">
                <span>歌单 {progress.playlistDone}/{progress.playlistTotal}</span>
                <span>批次 {progress.currentBatch}/{progress.batchTotal}</span>
                {progress.trackFailed > 0 ? (
                  <span className="text-caution">失败 {progress.trackFailed}</span>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="space-y-1.5">
            {(progress?.playlists ?? []).map((entry) => {
              const scene = SCENE_BY_ID[entry.scene];
              return (
                <div
                  key={entry.scene}
                  className="flex items-center gap-3 rounded-[8px] border border-line bg-surface/60 px-3 py-2"
                >
                  <span
                    className="flex size-7 shrink-0 items-center justify-center rounded-[6px] text-[12px]"
                    style={{ background: scene.accentSoft, color: scene.accent }}
                  >
                    {targetPlaylistId ? <ListPlus size={12} /> : scene.glyph}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[12.5px] text-ink">
                      <span className="font-medium">{entry.playlistName}</span>
                      {entry.created ? (
                        <span className="rounded-full border border-positive/30 bg-positive/[0.08] px-1.5 py-px text-[9.5px] text-positive">
                          新建
                        </span>
                      ) : entry.platformPlaylistId ? (
                        <span className="rounded-full border border-line px-1.5 py-px text-[9.5px] text-ink-4">
                          复用
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 truncate text-[10.5px] text-ink-4">{entry.message}</div>
                  </div>
                  <span
                    className={cn(
                      'shrink-0 font-mono text-[11.5px] tnum',
                      entry.state === 'failed' ? 'text-caution' : 'text-ink-2',
                    )}
                  >
                    {entry.addedTracks}/{entry.totalTracks}
                  </span>
                  {entry.state === 'done' ? (
                    <CheckCircle2 size={13} className="shrink-0 text-positive" />
                  ) : entry.state === 'failed' ? (
                    <AlertTriangle size={13} className="shrink-0 text-caution" />
                  ) : (
                    <Loader2 size={13} className="shrink-0 animate-spin text-ink-4" />
                  )}
                </div>
              );
            })}
          </div>

          {progress && progress.errors.length > 0 ? (
            <div>
              <SectionLabel>错误详情</SectionLabel>
              <ul className="mt-1.5 space-y-1">
                {progress.errors.map((item, index) => (
                  <li key={index} className="text-[11px] leading-relaxed text-caution/85">
                    {SCENE_BY_ID[item.scene]?.zh ?? item.scene}：{item.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : progress?.state === 'done' ? (
        /* ---------------- 完成态 ---------------- */
        <div className="space-y-4 py-2">
          <div className="flex items-start gap-3 rounded-[9px] border border-positive/25 bg-positive/[0.06] px-4 py-3.5">
            <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-positive" />
            <div>
              <div className="text-[13px] font-medium text-ink">{progress.message}</div>
              <div className="mt-1 text-[11.5px] leading-relaxed text-ink-3">
                共 {progress.playlistDone} 张歌单、{progress.trackAdded} 首曲目已写入平台。
                本次只新建或追加，未删除任何平台歌曲。
              </div>
            </div>
          </div>
          <div className="space-y-1.5">
            {progress.playlists.map((entry) => (
              <div
                key={entry.scene}
                className="flex items-center gap-3 rounded-[8px] border border-line bg-surface/60 px-3 py-2"
              >
                <span className="min-w-0 flex-1 text-[12px] text-ink">{entry.playlistName}</span>
                <span className="font-mono text-[11px] text-ink-3 tnum">
                  {entry.addedTracks} 首
                </span>
                {entry.platformPlaylistId ? (
                  <span className="font-mono text-[10px] text-ink-4">
                    ID {entry.platformPlaylistId}
                  </span>
                ) : null}
                <CheckCircle2 size={13} className="shrink-0 text-positive" />
              </div>
            ))}
          </div>
        </div>
      ) : plan ? (
        /* ---------------- 计划态（Dry Run） ---------------- */
        <div className="space-y-4">
          {/* 平台选择 */}
          {usable.length > 0 && !targetPlaylistId ? (
            <div className="flex items-center gap-2">
              <SectionLabel>目标平台</SectionLabel>
              <div className="flex gap-1">
                {usable.map((item) => (
                  <button
                    key={item.platform}
                    type="button"
                    onClick={() => { setChoices({}); setPlatform(item.platform); }}
                    className={cn(
                      'rounded-[6px] border px-2 py-1 text-[11px] transition-colors',
                      activePlatform?.platform === item.platform
                        ? 'border-ink-3/40 bg-white/[0.06] text-ink'
                        : 'border-line text-ink-3 hover:text-ink-2',
                    )}
                  >
                    {item.displayName}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {progress?.state === 'failed' || progress?.state === 'cancelled' ? <p role="alert" className="text-xs text-caution">{progress.message}。请在任务中心预览剩余同步；本次计划不可重复执行。</p> : null}
          <p className="text-xs text-ink-3">账号 ID：{plan.accountId} · 计划有效至 {plan.expiresAt ? new Date(plan.expiresAt).toLocaleTimeString() : '—'}</p>
          <SectionLabel>{targetPlaylistId ? '加入账号已有歌单' : '按场景选择已有歌单'}</SectionLabel>
          <p className="text-xs text-ink-3">{targetPlaylistId ? '只向这张歌单追加选中的歌曲，不改变原有歌单名称、成员顺序或歌曲场景标签。' : '可以直接追加到你创建的歌单。选择后重新核对重复歌曲；成功执行后会记住目标。无需新建另一套歌单。'}</p>
          {(plan.targets ?? plan.willCreate).map((entry) => <div key={`target-${entry.playlist}`} className="space-y-1 rounded-lg border border-line p-3 text-xs">
            <label className="flex flex-wrap items-center gap-2">{targetPlaylistId ? '加入目标' : `${SCENE_BY_ID[entry.playlist].zh} 的目标`}
              <select aria-label="目标歌单" disabled={!!targetPlaylistId} className="max-w-full rounded border border-line bg-inset p-1.5 text-ink" value={entry.platformPlaylistId ?? '__create__'} onChange={(e) => setChoices((prev) => ({ ...prev, [entry.playlist]: e.target.value }))}>
                <option value="__create__">新建「Songline · {SCENE_BY_ID[entry.playlist].zh}」</option>
                {entry.candidatePlaylists?.map((p) => <option key={p.id} value={p.id} disabled={p.canAppend === false}>追加到 {p.name}{p.trackCount === undefined ? '' : ` · ${p.trackCount} 首`}{p.canAppend === false ? '（非本人创建，不可追加）' : ''}（{p.id}）</option>)}
              </select>
            </label>
            <p className={entry.requiresTargetSelection ? 'text-caution' : 'text-ink-3'}>{entry.requiresTargetSelection ? '发现同名歌单，请明确选择目标后再同步。' : entry.action === 'append' ? `将追加 ${entry.tracks.length} 首；已存在 ${entry.existingTracks ?? 0} 首已跳过` : `将新建歌单并添加 ${entry.tracks.length} 首`}</p>
          </div>)}

          {/* 汇总三元组 */}
          <div className="grid grid-cols-3 divide-x divide-line rounded-[9px] border border-line bg-inset/50">
            {[
              { label: '新建歌单', value: totals.playlists, unit: '张' },
              { label: '写入曲目', value: totals.tracks, unit: '首' },
              { label: '跳过曲目', value: totals.skipped, unit: '首' },
            ].map((item) => (
              <div key={item.label} className="px-3.5 py-2.5">
                <div className="font-mono text-[9.5px] tracking-[0.12em] text-ink-4 uppercase">
                  {item.label}
                </div>
                <div className="mt-1 flex items-baseline gap-1">
                  <span
                    className={cn(
                      'text-[20px] leading-none font-semibold tnum',
                      item.label === '跳过曲目' && item.value > 0 ? 'text-caution' : 'text-ink',
                    )}
                  >
                    {item.value}
                  </span>
                  <span className="text-[11px] text-ink-4">{item.unit}</span>
                </div>
              </div>
            ))}
          </div>

          {/* 将新建的歌单 */}
          <div>
            <SectionLabel>本次目标歌单</SectionLabel>
            <div className="mt-2 space-y-1.5">
              {plan.willCreate.length === 0 ? (
                <p className="rounded-[8px] border border-line px-3 py-3 text-[12px] text-ink-4">
                  没有可写入的曲目。只有带平台歌曲 ID 的曲目才能同步。
                </p>
              ) : (
                plan.willCreate.map((entry: { playlist: TargetPlaylist; playlistName: string; tracks: Array<{ title: string; artist: string }> }) => {
                  const scene = SCENE_BY_ID[entry.playlist];
                  return (
                    <div
                      key={entry.playlist}
                      className="flex items-center gap-3 rounded-[8px] border border-line bg-surface/60 px-3 py-2"
                    >
                      <span
                        className="flex size-7 shrink-0 items-center justify-center rounded-[6px] text-[12px]"
                        style={{ background: scene.accentSoft, color: scene.accent }}
                      >
                        {targetPlaylistId ? <ListPlus size={12} /> : scene.glyph}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-[12.5px] text-ink">
                          <ListPlus size={11} className="text-ink-4" />
                          <span className="font-medium">{entry.playlistName}</span>
                          {!targetPlaylistId && <><ArrowRight size={10} className="text-ink-4" />
                          <span className="font-mono text-[11px] text-ink-3">{entry.playlist}</span></>}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-ink-4">
                          {entry.tracks.slice(0, 3).map((t) => `${t.title} · ${t.artist}`).join('　')}
                          {entry.tracks.length > 3 ? `　等 ${entry.tracks.length} 首` : ''}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[12px] text-ink-2 tnum">
                        {entry.tracks.length}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* 跳过的曲目 */}
          {plan.skipped.length > 0 ? (
            <div>
              <SectionLabel>将被跳过 · {plan.skipped.length} 首</SectionLabel>
              <div className="mt-2 max-h-[150px] overflow-y-auto rounded-[8px] border border-line">
                {plan.skipped.slice(0, 30).map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center gap-2 border-b border-line/60 px-3 py-1.5 last:border-b-0"
                  >
                    <CircleSlash size={11} className="shrink-0 text-ink-4" />
                    <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-2">
                      {item.title} <span className="text-ink-4">· {item.artist}</span>
                    </span>
                    <span className="shrink-0 text-[10.5px] text-caution/80">{item.reason}</span>
                  </div>
                ))}
                {plan.skipped.length > 30 ? (
                  <div className="px-3 py-1.5 text-[10.5px] text-ink-4">
                    还有 {plan.skipped.length - 30} 首…
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* 护栏声明 */}
          <div>
            <SectionLabel>本次执行的安全约束</SectionLabel>
            <ul className="mt-2 space-y-1.5">
              {plan.guardrails.map((item) => (
                <li key={item} className="flex items-start gap-1.5 text-[11.5px] text-ink-3">
                  <ShieldCheck size={11} className="mt-0.5 shrink-0 text-positive/80" />
                  {item}
                </li>
              ))}
            </ul>
          </div>

          {/* 二次确认 */}
          <label
            className={cn(
              'flex cursor-pointer items-start gap-2.5 rounded-[8px] border px-3 py-2.5 transition-colors',
              acknowledged ? 'border-midnight/40 bg-midnight/[0.07]' : 'border-line bg-white/[0.02]',
            )}
          >
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
              className="mt-0.5 size-3.5 accent-midnight"
            />
            <span className="text-[11.5px] leading-relaxed text-ink-2">
              我已确认上述账号和目标：新建 {totals.playlists} 张、追加到 {plan.willCreate.filter((e) => e.action === 'append').length} 张歌单，写入 {totals.tracks} 首。不会删除平台歌曲。
            </span>
          </label>

          {!platformReady ? (
            <div className="flex items-start gap-2 rounded-[8px] border border-line bg-white/[0.02] px-3 py-2.5">
              <Lock size={12} className="mt-px shrink-0 text-ink-4" />
              <p className="text-[11.5px] leading-relaxed text-ink-4">
                还没有已登录的平台账号。请先到「平台账号」页扫码登录，
                登录后本按钮会自动解锁。
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
