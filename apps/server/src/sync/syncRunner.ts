/**
 * 同步执行器：把 Dry Run 计划真正写到平台。
 *
 * 护栏（对应需求硬约束）：
 * 1. 只调用 adapter.createPlaylist / adapter.addTracksToPlaylist，接口层面就不存在删除
 * 2. 每批 chunkSize 首，批间隔 throttleMs，参数来自 settings.sync
 * 3. 单批失败只重试该批，最多 maxRetries 次；已写入的曲目不会重复添加
 * 4. 每步进度写入内存状态，供 SSE 推送与断线后轮询
 * 5. 已存在的同名歌单默认复用而不是新建同名副本（可关）
 */
import type { Settings, SyncPlan, SyncPlanEntry, TargetPlaylist } from '@musicmanage/shared';
import type { MusicPlatformAdapter } from '../adapters/types.js';

export type SyncState = 'idle' | 'running' | 'done' | 'failed' | 'cancelled';

export interface SyncPlaylistProgress {
  scene: TargetPlaylist;
  playlistName: string;
  platformPlaylistId: string | null;
  created: boolean;
  totalTracks: number;
  addedTracks: number;
  failedTracks: number;
  state: 'pending' | 'creating' | 'writing' | 'done' | 'failed';
  message: string;
}

export interface SyncProgress {
  state: SyncState;
  platform: string | null;
  playlistTotal: number;
  playlistDone: number;
  trackTotal: number;
  trackAdded: number;
  trackFailed: number;
  currentBatch: number;
  batchTotal: number;
  playlists: SyncPlaylistProgress[];
  message: string;
  startedAt: string | null;
  finishedAt: string | null;
  errors: Array<{ scene: TargetPlaylist; message: string }>;
}

type Listener = (progress: SyncProgress) => void;

const emptyProgress = (): SyncProgress => ({
  state: 'idle',
  platform: null,
  playlistTotal: 0,
  playlistDone: 0,
  trackTotal: 0,
  trackAdded: 0,
  trackFailed: 0,
  currentBatch: 0,
  batchTotal: 0,
  playlists: [],
  message: '尚未开始',
  startedAt: null,
  finishedAt: null,
  errors: [],
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function chunk<T>(items: T[], size: number): T[][] {
  const safe = Math.max(1, Math.floor(size) || 30);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += safe) out.push(items.slice(i, i + safe));
  return out;
}

export class SyncRunner {
  private progress: SyncProgress = emptyProgress();
  private listeners = new Set<Listener>();
  private running = false;
  private cancelled = false;

  getProgress(): SyncProgress {
    return { ...this.progress, playlists: this.progress.playlists.map((p) => ({ ...p })) };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getProgress());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<SyncProgress> = {}): void {
    this.progress = { ...this.progress, ...patch };
    const snapshot = this.getProgress();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // 订阅者异常不影响同步
      }
    }
  }

  private patchPlaylist(scene: TargetPlaylist, patch: Partial<SyncPlaylistProgress>): void {
    const playlists = this.progress.playlists.map((entry) =>
      entry.scene === scene ? { ...entry, ...patch } : entry,
    );
    this.emit({ playlists });
  }

  cancel(): void {
    if (this.running) {
      this.cancelled = true;
      this.emit({ message: '正在停止：当前批次结束后退出' });
    }
  }

  get isRunning(): boolean {
    return this.running;
  }

  /**
   * 执行同步。调用前必须已经过 Dry Run 确认。
   * @param options.reuseExisting 平台上已有同名歌单时复用，默认 true
   */
  async run(
    adapter: MusicPlatformAdapter,
    plan: SyncPlan,
    settings: Settings,
    options: { reuseExisting?: boolean } = {},
  ): Promise<SyncProgress> {
    if (this.running) throw new Error('已有同步任务在运行');
    if (!adapter.implemented) {
      throw new Error(`${adapter.displayName} 适配器尚未接通，无法执行同步`);
    }

    this.running = true;
    this.cancelled = false;

    const entries = plan.willCreate.filter((entry) => entry.tracks.length > 0);
    this.progress = {
      ...emptyProgress(),
      state: 'running',
      platform: adapter.platform,
      playlistTotal: entries.length,
      trackTotal: entries.reduce((sum, entry) => sum + entry.tracks.length, 0),
      message: `开始同步 ${entries.length} 张歌单`,
      startedAt: new Date().toISOString(),
      playlists: entries.map((entry) => ({
        scene: entry.playlist,
        playlistName: entry.playlistName,
        platformPlaylistId: null,
        created: false,
        totalTracks: entry.tracks.length,
        addedTracks: 0,
        failedTracks: 0,
        state: 'pending',
        message: '等待中',
      })),
    };
    this.emit();

    try {
      // 复用已有同名歌单：避免重复同步堆出一批同名副本
      let existing = new Map<string, string>();
      if (options.reuseExisting !== false) {
        try {
          const remote = await adapter.getUserPlaylists();
          existing = new Map(remote.map((p) => [p.name, p.id]));
        } catch {
          // 拿不到列表就全部新建，不影响主流程
        }
      }

      for (const entry of entries) {
        if (this.cancelled) break;
        await this.syncOne(adapter, entry, settings, existing);
        this.emit({ playlistDone: this.progress.playlistDone + 1 });
      }

      if (this.cancelled) {
        this.emit({
          state: 'cancelled',
          message: `已取消：已写入 ${this.progress.trackAdded} 首`,
          finishedAt: new Date().toISOString(),
        });
      } else {
        const failed = this.progress.trackFailed;
        this.emit({
          state: failed > 0 ? 'failed' : 'done',
          message:
            failed > 0
              ? `完成但有失败：成功 ${this.progress.trackAdded} 首，失败 ${failed} 首`
              : `同步完成：${this.progress.playlistDone} 张歌单，共 ${this.progress.trackAdded} 首`,
          finishedAt: new Date().toISOString(),
        });
      }
      return this.getProgress();
    } catch (error) {
      this.emit({
        state: 'failed',
        message: (error as Error).message,
        finishedAt: new Date().toISOString(),
      });
      return this.getProgress();
    } finally {
      this.running = false;
    }
  }

  private async syncOne(
    adapter: MusicPlatformAdapter,
    entry: SyncPlanEntry,
    settings: Settings,
    existing: Map<string, string>,
  ): Promise<void> {
    const scene = entry.playlist;

    // ---- 1. 确定目标歌单 ----
    const reused = existing.get(entry.playlistName);
    let playlistId: string | null = reused ?? null;

    if (!playlistId) {
      this.patchPlaylist(scene, { state: 'creating', message: '正在新建歌单' });
      try {
        const created = await adapter.createPlaylist(entry.playlistName);
        playlistId = created.playlistId;
        this.patchPlaylist(scene, {
          platformPlaylistId: created.playlistId,
          created: true,
          state: 'writing',
          message: '歌单已创建',
        });
      } catch (error) {
        this.patchPlaylist(scene, {
          state: 'failed',
          failedTracks: entry.tracks.length,
          message: `新建歌单失败：${(error as Error).message}`,
        });
        this.emit({
          trackFailed: this.progress.trackFailed + entry.tracks.length,
          errors: [...this.progress.errors, { scene, message: (error as Error).message }].slice(-8),
        });
        return;
      }
    } else {
      this.patchPlaylist(scene, {
        platformPlaylistId: playlistId,
        created: false,
        state: 'writing',
        message: '复用已有同名歌单',
      });
    }

    // ---- 2. 分批写入 ----
    const batches = chunk(
      entry.tracks.map((track) => track.platformTrackId).filter(Boolean),
      settings.sync.chunkSize,
    );
    this.emit({ batchTotal: this.progress.batchTotal + batches.length });

    for (let index = 0; index < batches.length; index += 1) {
      if (this.cancelled) return;
      const batch = batches[index];
      this.emit({
        currentBatch: this.progress.currentBatch + 1,
        message: `${entry.playlistName}：第 ${index + 1}/${batches.length} 批（${batch.length} 首）`,
      });

      const maxAttempts = Math.max(1, settings.sync.maxRetries + 1);
      let attempt = 0;
      let addedCount = 0;
      let rejectedCount = 0;
      let lastError: string | null = null;

      while (attempt < maxAttempts && addedCount === 0 && rejectedCount === 0) {
        attempt += 1;
        try {
          const result = await adapter.addTracksToPlaylist(playlistId, batch, {
            chunkSize: settings.sync.chunkSize,
            throttleMs: settings.sync.throttleMs,
          });
          addedCount = result.added.length;
          // 被拒绝的曲目也算「这一批已有结论」：重试只会得到同样的拒绝，
          // 而且重复累加会让失败数翻倍（曾出现 8 首记成 24 首）。
          rejectedCount = result.rejected.length;
          if (rejectedCount > 0) lastError = result.rejected[0].reason;
        } catch (error) {
          lastError = (error as Error).message;
          if (attempt < maxAttempts) {
            await sleep(Math.min(8000, 900 * 2 ** (attempt - 1)));
          }
        }
      }

      // 只有「既没写入也没被明确拒绝」才是彻底失败（例如重试耗尽仍抛错）
      const failed = batch.length - addedCount - rejectedCount;
      if (failed > 0) {
        const current = this.progress.playlists.find((p) => p.scene === scene);
        this.patchPlaylist(scene, {
          failedTracks: (current?.failedTracks ?? 0) + failed,
          message: `第 ${index + 1} 批失败：${lastError ?? '未知原因'}`,
        });
        this.emit({
          trackFailed: this.progress.trackFailed + failed,
          errors: [
            ...this.progress.errors,
            { scene, message: `批次 ${index + 1}: ${lastError ?? '未知原因'}` },
          ].slice(-8),
        });
      }

      if (rejectedCount > 0) {
        const current = this.progress.playlists.find((p) => p.scene === scene);
        this.patchPlaylist(scene, {
          failedTracks: (current?.failedTracks ?? 0) + rejectedCount,
        });
        this.emit({
          trackFailed: this.progress.trackFailed + rejectedCount,
          errors: [
            ...this.progress.errors,
            { scene, message: `批次 ${index + 1}: ${lastError ?? '部分曲目被拒绝'}` },
          ].slice(-8),
        });
      }

      if (addedCount > 0) {
        const current = this.progress.playlists.find((p) => p.scene === scene);
        this.patchPlaylist(scene, {
          addedTracks: (current?.addedTracks ?? 0) + addedCount,
          message: `已写入 ${(current?.addedTracks ?? 0) + addedCount}/${entry.tracks.length}`,
        });
        this.emit({ trackAdded: this.progress.trackAdded + addedCount });
      }

      // 批间隔节流（最后一批不留等待）
      if (index < batches.length - 1 && !this.cancelled) {
        await sleep(settings.sync.throttleMs);
      }
    }

    const finished = this.progress.playlists.find((p) => p.scene === scene);
    this.patchPlaylist(scene, {
      state: 'done',
      message: `完成：${finished?.addedTracks ?? 0} 首`,
    });
  }
}

export const syncRunner = new SyncRunner();
