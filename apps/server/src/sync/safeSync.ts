import { sortPlaylist } from '@musicmanage/shared';
import { createHash, randomUUID } from 'node:crypto';
import type { LibraryState, Settings, SyncPlan, TargetPlaylist } from '@musicmanage/shared';
import type { MusicPlatformAdapter } from '../adapters/types.js';
import { library } from '../lib/libraryService.js';
import { readData, writeData, snapshotLibrary } from '../store/jsonStore.js';
import { journal } from '../jobs/journal.js';
import type { SyncProgress } from './syncRunner.js';

type Bindings = Record<string, string>;
type StoredPlan = { plan: SyncPlan; sync: Settings['sync']; beforeIds: string[]; used?: boolean };
type SyncRun = { jobId: string; plan: SyncPlan; progress: SyncProgress; creatingScene?: TargetPlaylist; beforeIds: string[] };
const fingerprint = (state: LibraryState) => createHash('sha256').update(JSON.stringify(state.songs)).digest('hex');
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const remoteIds = async (adapter: MusicPlatformAdapter, id: string) => new Set(adapter.getPlaylistTrackIds
  ? await adapter.getPlaylistTrackIds(id) : (await adapter.getPlaylistTracks(id)).map((s) => s.platformTrackId).filter((id): id is string => Boolean(id)));
const key = (plan: SyncPlan, scene: TargetPlaylist) => `${plan.platform}:${plan.accountId}:${scene}`;

/** 写入前存计划和每步意图；遇到不确定结果先查远端，再决定是否重试。 */
export class SafeSync {
  private running = false;
  private cancelled = false;
  private listeners = new Set<(p: SyncProgress) => void>();
  private progress: SyncProgress = { state: 'idle', platform: null, playlistTotal: 0, playlistDone: 0,
    trackTotal: 0, trackAdded: 0, trackFailed: 0, currentBatch: 0, batchTotal: 0,
    playlists: [], message: '尚未开始', startedAt: null, finishedAt: null, errors: [] };
  get isRunning() { return this.running; }
  getProgress(): SyncProgress { return structuredClone(this.progress); }
  subscribe(fn: (p: SyncProgress) => void) { this.listeners.add(fn); fn(this.getProgress()); return () => { this.listeners.delete(fn); }; }
  cancel() { this.cancelled = true; }
  private emit(patch: Partial<SyncProgress>) {
    this.progress = { ...this.progress, ...patch };
    for (const fn of this.listeners) { try { fn(this.getProgress()); } catch { /* disconnected UI */ } }
  }
  async recover() {
    const runs = await readData<SyncRun[]>('sync-runs.json', []);
    const jobs = await journal.list();
    const songs = runs.length ? await library.songs().catch(() => []) : [];
    // Backfill older successful writes from per-track audit records, never from plan totals.
    for (const run of runs) {
      if (!run.plan.accountId || !run.plan.platform || run.plan.directTargetPlaylistId) continue;
      const completed = new Set(jobs.find((j) => j.id === run.jobId)?.items.filter((i) => i.state === 'done').map((i) => i.id) ?? []);
      for (const entry of run.plan.willCreate) {
        const playlistId = run.progress.playlists.find((p) => p.scene === entry.playlist)?.platformPlaylistId;
        if (!playlistId) continue;
        const ids = entry.tracks.filter((t) => completed.has(t.id) && songs.some((s) => s.id === t.id && s.platformTrackId === t.platformTrackId && s.platform === run.plan.platform)).map((t) => t.id);
        if (ids.length) await library.recordSync(ids, { platform: run.plan.platform, accountId: run.plan.accountId, playlistId, scene: entry.playlist, syncedAt: run.progress.finishedAt ?? run.progress.startedAt ?? jobs.find((j) => j.id === run.jobId)!.updatedAt });
      }
    }
    const last = runs.at(-1);
    if (last) this.progress = { ...last.progress, state: last.progress.state === 'running' ? 'cancelled' : last.progress.state,
      message: last.progress.state === 'running' ? '服务重启，同步已暂停；从任务中心预览后继续' : last.progress.message };
  }
  async prepare(adapter: MusicPlatformAdapter, settings: Settings, options: {
    scenes?: TargetPlaylist[]; choices?: Record<string, string>; resumeJobId?: string; songIds?: string[]; sortPreset?: 'original' | 'energy' | 'language' | 'arc'; targetPlaylistId?: string;
  } = {}): Promise<SyncPlan> {
    if (this.running) throw new Error('同步运行中，请先停止');
    const login = await adapter.checkLoginStatus();
    if (!login.loggedIn || !login.userId) throw new Error('请先登录；同步需要可识别的账号 ID');
    const remote = await adapter.getUserPlaylists(); // 读不到就停止，不能默认全部新建
    const runs = await readData<SyncRun[]>('sync-runs.json', []);
    const resumeTarget = options.resumeJobId && runs.find((r) => r.jobId === options.resumeJobId);
    if (resumeTarget && resumeTarget.plan.directTargetPlaylistId) options = { ...options, targetPlaylistId: resumeTarget.plan.directTargetPlaylistId, songIds: resumeTarget.plan.willCreate.flatMap((e) => e.tracks.map((t) => t.id)) };
    const bindings = await readData<Bindings>('sync-bindings.json', {});
    const plan = await library.buildPlan(options.scenes, adapter.platform);
    if (options.targetPlaylistId) {
      const target = remote.find((p) => p.id === options.targetPlaylistId);
      if (!target || target.canAppend === false) throw new Error('请选择当前账号可追加的已有歌单');
      if (!options.songIds?.length) throw new Error('请先选择要加入歌单的歌曲');
      const selected = (await library.songs()).filter((s) => options.songIds!.includes(s.id));
      const valid = selected.filter((s) => s.platform === adapter.platform && s.platformTrackId);
      plan.directTargetPlaylistId = target.id;
      plan.willCreate = [{ playlist: 'daily', playlistName: target.name, tracks: valid.map((s) => ({ id: s.id, title: s.title, artist: s.artist, platformTrackId: s.platformTrackId! })) }];
      plan.skipped = selected.filter((s) => !valid.includes(s)).map((s) => ({ id: s.id, title: s.title, artist: s.artist, reason: '缺少所选平台的歌曲 ID' }));
    }
    if (options.sortPreset && !['original', 'energy', 'language', 'arc'].includes(options.sortPreset)) throw new Error('未知排序预设');
    plan.sortPreset = options.sortPreset ?? 'original';
    const metadata = new Map((await library.songs()).map((s) => [s.id, s]));
    for (const entry of plan.willCreate) {
      if (options.songIds) entry.tracks = entry.tracks.filter((t) => options.songIds!.includes(t.id));
      const order = sortPlaylist(entry.tracks.map((t) => metadata.get(t.id)!), plan.sortPreset);
      const rank = new Map(order.map((s, index) => [s.id, index]));
      entry.tracks.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    }
    Object.assign(plan, { platform: adapter.platform, accountId: login.userId,
      planId: randomUUID(), libraryRevision: fingerprint(await library.get()), expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() });
    // 对中断的新建请求做结果核对，避免网络超时后又建一张。
    for (const run of runs.filter((r) => r.plan.platform === plan.platform && r.plan.accountId === plan.accountId && r.creatingScene)) {
      const entry = run.plan.willCreate.find((e) => e.playlist === run.creatingScene);
      if (!entry) continue;
      const discovered = remote.filter((p) => !run.beforeIds.includes(p.id) && p.name === entry.playlistName);
      if (discovered.length === 1 && !bindings[key(plan, entry.playlist)]) bindings[key(plan, entry.playlist)] = discovered[0].id;
    }
    if (options.resumeJobId) {
      const old = (await journal.list()).find((j) => j.id === options.resumeJobId && j.kind === 'sync' && j.platform === adapter.platform);
      const original = runs.find((r) => r.jobId === options.resumeJobId);
      if (!old || (original?.plan.accountId ?? old.accountId) !== login.userId || old.state === 'running') throw new Error('任务不属于当前账号或尚在运行');
      const wanted = new Set(old.items.filter((i) => !['done', 'skipped'].includes(i.state)).map((i) => i.id));
      for (const entry of plan.willCreate) entry.tracks = entry.tracks.filter((t) => wanted.has(t.id));
    }
    for (const entry of plan.willCreate) {
      entry.playlistName = `Songline · ${entry.playlistName}`;
      const selection = plan.directTargetPlaylistId ?? options.choices?.[entry.playlist] ?? bindings[key(plan, entry.playlist)];
      const chosen = selection === '__create__' ? undefined : selection;
      entry.candidatePlaylists = remote.map((p) => ({ id: p.id, name: p.name, trackCount: p.trackCount, canAppend: p.canAppend }));
      if (chosen) {
        if (!remote.some((p) => p.id === chosen)) throw new Error('绑定的目标歌单不存在，请重新选择');
        if (remote.find((p) => p.id === chosen)?.canAppend === false) throw new Error('所选歌单不可追加，请选择自己创建的歌单');
        entry.platformPlaylistId = chosen; entry.action = 'append';
        entry.playlistName = remote.find((p) => p.id === chosen)!.name;
        const ids = await remoteIds(adapter, chosen);
        const already = entry.tracks.filter((t) => ids.has(t.platformTrackId));
        entry.existingTracks = already.length;
        plan.skipped.push(...already.map((t) => ({ ...t, reason: '目标歌单已包含' })));
        entry.tracks = entry.tracks.filter((t) => !ids.has(t.platformTrackId));
      } else {
        entry.action = 'create';
        entry.requiresTargetSelection = remote.some((p) => p.name === entry.playlistName);
      }
    }
    plan.targets = structuredClone(plan.willCreate);
    plan.willCreate = plan.willCreate.filter((e) => e.tracks.length > 0);
    if (new Set(plan.willCreate.map((e) => e.platformPlaylistId).filter(Boolean)).size !== plan.willCreate.filter((e) => e.platformPlaylistId).length) throw new Error('不同场景请选择不同目标歌单');
    plan.totalTracks = plan.willCreate.reduce((n, e) => n + e.tracks.length, 0);
    plan.guardrails = ['只新建或追加，不删除任何平台歌曲', `每批 ${settings.sync.chunkSize} 首，间隔 ${settings.sync.throttleMs}ms`, '计划绑定当前账号和曲库，15 分钟内有效；重复曲目自动跳过'];
    const stored = await readData<StoredPlan[]>('sync-plans.json', []);
    await writeData('sync-plans.json', [...stored.filter((p) => Date.parse(p.plan.expiresAt!) > Date.now()), { plan, sync: settings.sync, beforeIds: remote.map((p) => p.id) }].slice(-20));
    return plan;
  }
  async validatePlan(adapter: MusicPlatformAdapter, planId: string): Promise<StoredPlan> {
    const stored = (await readData<StoredPlan[]>('sync-plans.json', [])).find((p) => p.plan.planId === planId);
    if (!stored || stored.used || Date.parse(stored.plan.expiresAt!) <= Date.now()) throw new Error('计划已使用或过期，请重新预览');
    const { plan } = stored;
    const login = await adapter.checkLoginStatus();
    if (!login.loggedIn || login.userId !== plan.accountId || adapter.platform !== plan.platform) throw new Error('账号已变化，请重新预览');
    if (fingerprint(await library.get()) !== plan.libraryRevision) throw new Error('曲库已变化，请重新预览后确认');
    if (plan.willCreate.some((e) => e.requiresTargetSelection)) throw new Error('存在同名歌单，请先选择要追加的目标');
    if (!plan.totalTracks) throw new Error('没有需要同步的歌曲');
    return stored;
  }
  async run(adapter: MusicPlatformAdapter, planId: string): Promise<SyncProgress> {
    if (this.running) throw new Error('同步任务运行中');
    this.running = true; this.cancelled = false;
    let run: SyncRun | undefined;
    let jobId: string | undefined;
    try {
      const stored = await this.validatePlan(adapter, planId);
      const plans = await readData<StoredPlan[]>('sync-plans.json', []);
      const { plan, sync } = stored;
      const items = plan.willCreate.flatMap((e) => e.tracks);
      jobId = await journal.start('sync', items, adapter.platform, { accountId: plan.accountId, planId });
      const matched = plans.find((p) => p.plan.planId === planId);
      if (!matched) throw new Error('计划不可用，请重新预览');
      matched.used = true; await writeData('sync-plans.json', plans);
      await snapshotLibrary('before-sync');
      const progress: SyncProgress = { ...this.progress, state: 'running', platform: adapter.platform,
        playlistTotal: plan.willCreate.length, playlistDone: 0, trackTotal: plan.totalTracks, trackAdded: 0,
        trackFailed: 0, currentBatch: 0, batchTotal: plan.willCreate.reduce((n, e) => n + Math.ceil(e.tracks.length / sync.chunkSize), 0),
        playlists: [], errors: [], message: '正在执行已确认计划', startedAt: new Date().toISOString(), finishedAt: null };
      run = { jobId, plan, progress, beforeIds: stored.beforeIds };
      const activeJobId = jobId;
      const checkpoint = async () => {
        run!.progress = this.getProgress();
        const runs = await readData<SyncRun[]>('sync-runs.json', []);
        await writeData('sync-runs.json', [...runs.filter((r) => r.jobId !== activeJobId), run!].slice(-100));
      };
      this.emit(progress); await checkpoint();
      const bindings = await readData<Bindings>('sync-bindings.json', {});
      for (const entry of plan.willCreate) {
        if (this.cancelled) break;
        let playlistId = entry.platformPlaylistId;
        if (!playlistId) {
          run.creatingScene = entry.playlist; await checkpoint();
          playlistId = (await adapter.createPlaylist(entry.playlistName)).playlistId;
          // 保存 ID 后才进行任何加歌；崩溃时由 beforeIds + 名称核对新建结果。
          if (!plan.directTargetPlaylistId) bindings[key(plan, entry.playlist)] = playlistId;
          await writeData('sync-bindings.json', bindings);
          run.creatingScene = undefined; await checkpoint();
        } else {
          if (!plan.directTargetPlaylistId) bindings[key(plan, entry.playlist)] = playlistId;
          await writeData('sync-bindings.json', bindings);
        }
        this.progress.playlists.push({ scene: entry.playlist, playlistName: entry.playlistName, platformPlaylistId: playlistId,
          created: !entry.platformPlaylistId, totalTracks: entry.tracks.length, addedTracks: 0, failedTracks: 0, state: 'writing', message: '核对远端歌曲' });
        const pp = this.progress.playlists.at(-1)!;
        for (let offset = 0; offset < entry.tracks.length && !this.cancelled; offset += sync.chunkSize) {
          const batch = entry.tracks.slice(offset, offset + sync.chunkSize);
          let present = await remoteIds(adapter, playlistId);
          let pending = batch.filter((t) => !present.has(t.platformTrackId));
          const rejected = new Map<string, string>();
          for (const track of batch) await journal.item(jobId, track.id, present.has(track.platformTrackId) ? 'done' : 'running');
          await checkpoint();
          for (let attempt = 0; pending.length && attempt <= sync.maxRetries && !this.cancelled; attempt++) {
            try {
              const result = await adapter.addTracksToPlaylist(playlistId, pending.map((t) => t.platformTrackId), sync);
              for (const id of result.added) present.add(id);
              for (const item of result.rejected) rejected.set(item.trackId, item.reason);
            } catch {
              // 超时可能已经写入成功。核对失败时直接暂停，绝不盲重发。
              present = await remoteIds(adapter, playlistId);
            }
            pending = pending.filter((t) => !present.has(t.platformTrackId) && !rejected.has(t.platformTrackId));
            if (pending.length && attempt < sync.maxRetries) await pause(Math.max(sync.throttleMs, 900 * 2 ** attempt));
          }
          for (const track of batch) {
            const done = present.has(track.platformTrackId);
            await journal.item(jobId, track.id, done ? 'done' : 'failed', done ? undefined : rejected.get(track.platformTrackId) ?? '写入未确认，可核对后重试');
            if (done) { pp.addedTracks++; this.progress.trackAdded++; }
            else { pp.failedTracks++; this.progress.trackFailed++; }
          }
          const confirmed = batch.filter((t) => present.has(t.platformTrackId)).map((t) => t.id);
          if (confirmed.length && !plan.directTargetPlaylistId) await library.recordSync(confirmed, { platform: adapter.platform, accountId: plan.accountId!, playlistId, scene: entry.playlist, syncedAt: new Date().toISOString() });
          this.emit({ currentBatch: this.progress.currentBatch + 1, message: `${entry.playlistName}：已完成 ${offset + batch.length}/${entry.tracks.length}` });
          await checkpoint();
          if (!this.cancelled) await pause(sync.throttleMs);
        }
        pp.state = this.cancelled || pp.failedTracks ? 'failed' : 'done'; pp.message = this.cancelled ? '已暂停' : `成功 ${pp.addedTracks}，失败 ${pp.failedTracks}`;
        this.emit({ playlistDone: this.progress.playlistDone + 1 }); await checkpoint();
      }
      this.emit({ state: this.cancelled ? 'cancelled' : this.progress.trackFailed ? 'failed' : 'done', finishedAt: new Date().toISOString(), message: this.cancelled ? '已停止，已写入的歌曲保留' : `同步结束：成功 ${this.progress.trackAdded} 首，失败 ${this.progress.trackFailed} 首` });
      await journal.finish(jobId, this.progress.state === 'done' ? 'done' : this.progress.state === 'cancelled' ? 'cancelled' : 'failed', this.progress.message);
      await checkpoint(); return this.getProgress();
    } catch (error) {
      this.emit({ state: 'failed', message: (error as Error).message, finishedAt: new Date().toISOString() });
      if (run) {
        await journal.finish(run.jobId, 'failed', this.progress.message);
        run.progress = this.getProgress();
        const runs = await readData<SyncRun[]>('sync-runs.json', []);
        await writeData('sync-runs.json', [...runs.filter((r) => r.jobId !== run!.jobId), run].slice(-100));
      } else if (jobId) await journal.finish(jobId, 'failed', this.progress.message);
      throw error;
    } finally { this.running = false; }
  }
}
export const safeSync = new SafeSync();
