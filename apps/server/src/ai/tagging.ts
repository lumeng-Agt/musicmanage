/**
 * 批量打标编排器。
 *
 * 职责：
 * - 维护一次打标任务的进度状态（供 SSE 与轮询读取）
 * - 按 batchSize 切批，逐批调用模型，失败自动重试（指数退避）
 * - 单批失败不阻塞整体；已成功的批次立刻落库，中断也不丢
 * - 默认跳过人工改判过的曲目（analysisSource === 'manual'）
 *
 * 归类不在这里发生：写回时只写听感字段，target_playlist 由 libraryService 用 mapScene 计算。
 */
import type { SongItem, Settings } from '@musicmanage/shared';
import { personalizedPrompt, analysisKey, cachedTag, cacheTag } from './personalization.js';
import { chat } from './openaiClient.js';
import {
  buildUserPrompt,
  chunkSongs,
  parseTagResponse,
  SYSTEM_PROMPT,
  type TagInput,
  type TagResult,
} from './prompt.js';

export type JobState = 'idle' | 'running' | 'done' | 'failed' | 'cancelled';

export interface TaggingProgress {
  state: JobState;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  batchIndex: number;
  batchTotal: number;
  currentTitles: string[];
  message: string;
  startedAt: string | null;
  finishedAt: string | null;
  errors: Array<{ batch: number; message: string }>;
}

export interface RunOptions {
  songIds?: string[];
  /** 覆盖人工结果：默认 false，保护人工复核成果 */
  overwriteManual?: boolean;
  /** 只处理从未分析过的曲目 */
  onlyPending?: boolean;
}

type Listener = (progress: TaggingProgress) => void;

const emptyProgress = (): TaggingProgress => ({
  state: 'idle',
  total: 0,
  processed: 0,
  succeeded: 0,
  failed: 0,
  skipped: 0,
  batchIndex: 0,
  batchTotal: 0,
  currentTitles: [],
  message: '尚未开始',
  startedAt: null,
  finishedAt: null,
  errors: [],
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class TaggingJob {
  private progress: TaggingProgress = emptyProgress();
  private listeners = new Set<Listener>();
  private cancelled = false;
  private running = false;

  getProgress(): TaggingProgress {
    return { ...this.progress };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getProgress());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<TaggingProgress>): void {
    this.progress = { ...this.progress, ...patch };
    for (const listener of this.listeners) {
      try {
        listener(this.getProgress());
      } catch {
        // 单个订阅者异常不影响任务本身
      }
    }
  }

  cancel(): void {
    if (this.running) {
      this.cancelled = true;
      this.emit({ message: '正在停止：当前批次结束后退出' });
    }
  }

  /**
   * 执行一次打标。
   * @param songs 候选曲目（调用方已按 songIds / onlyPending 过滤）
   * @param persist 写回单曲的函数，由 libraryService 提供
   */
  async run(
    songs: SongItem[],
    settings: Settings,
    persist: (id: string, tag: TagResult) => Promise<void>,
    onFailed?: (id: string, message: string) => Promise<void>,
  ): Promise<TaggingProgress> {
    if (this.running) throw new Error('已有打标任务在运行');
    this.running = true;
    this.cancelled = false;

    let systemPrompt: string;
    try { systemPrompt = await personalizedPrompt(SYSTEM_PROMPT); }
    catch (error) { this.running = false; throw error; }
    const aliases = new Map<string, SongItem[]>();
    const representatives: SongItem[] = [];
    for (const song of songs) {
      const key = analysisKey(song, settings, systemPrompt);
      const group = aliases.get(key);
      if (group) group.push(song); else { aliases.set(key, [song]); representatives.push(song); }
    }
    const batches = chunkSongs(representatives, settings.ai.batchSize);
    this.progress = {
      ...emptyProgress(),
      state: 'running',
      total: songs.length,
      batchTotal: batches.length,
      message: `开始分析 ${songs.length} 首，共 ${batches.length} 批`,
      startedAt: new Date().toISOString(),
    };
    this.emit({});

    try {
      for (let index = 0; index < batches.length; index += 1) {
        if (this.cancelled) {
          this.emit({ state: 'cancelled', message: '已取消', finishedAt: new Date().toISOString() });
          return this.getProgress();
        }

        const batch = batches[index];
        this.emit({
          batchIndex: index + 1,
          currentTitles: batch.map((song) => song.title),
          message: `第 ${index + 1}/${batches.length} 批：${batch.length} 首`,
        });

        const cached = new Map<string, TagResult>();
        for (const song of batch) { const tag = await cachedTag(analysisKey(song, settings, systemPrompt)); if (tag) cached.set(song.id, tag); }
        const inputs: TagInput[] = batch.filter((song) => !cached.has(song.id)).map((song) => ({
          id: song.id,
          title: song.title,
          artist: song.artist,
          album: song.album,
          durationMs: song.durationMs,
        }));

        let attempt = 0;
        let applied = 0;
        const maxAttempts = Math.max(1, settings.sync.maxRetries + 1);
        let lastError = '';
        const appliedIds = new Set<string>();

        while (attempt < maxAttempts && applied === 0) {
          attempt += 1;
          try {
            const content = inputs.length ? await chat(
              settings.ai,
              [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: buildUserPrompt(inputs) },
              ],
              { timeoutMs: 120_000, maxTokens: 4096 },
            ) : '{"results":[]}';
            const { tags } = parseTagResponse(
              content,
              inputs.map((input) => input.id),
            );

            for (const [id, tag] of cached) tags.set(id, tag);
            for (const [id, tag] of tags) {
              const representative = batch.find((s) => s.id === id)!;
              const key = analysisKey(representative, settings, systemPrompt);
              await cacheTag(key, tag);
              for (const song of aliases.get(key) ?? [representative]) {
                await persist(song.id, tag); applied += 1; appliedIds.add(song.id);
              }
            }

            if (applied === 0) {
              lastError = '模型返回的结果全部未通过校验';
            }
          } catch (error) {
            lastError = (error as Error).message;
            if (attempt < maxAttempts) {
              await sleep(Math.min(8000, 700 * 2 ** (attempt - 1)));
            }
          }
        }

        const expanded = batch.flatMap((song) => aliases.get(analysisKey(song, settings, systemPrompt)) ?? [song]);
        const failedInBatch = expanded.length - applied;
        for (const song of expanded) if (!appliedIds.has(song.id)) await onFailed?.(song.id, lastError || '结果缺失或未通过校验');
        this.emit({
          processed: this.progress.processed + expanded.length,
          succeeded: this.progress.succeeded + applied,
          failed: this.progress.failed + failedInBatch,
          errors:
            failedInBatch > 0 && lastError
              ? [...this.progress.errors, { batch: index + 1, message: lastError }].slice(-8)
              : this.progress.errors,
          message:
            failedInBatch > 0
              ? `第 ${index + 1} 批完成：成功 ${applied}，失败 ${failedInBatch}`
              : `第 ${index + 1} 批完成：成功 ${applied}`,
        });
      }

      this.emit({
        state: 'done',
        currentTitles: [],
        message: `完成：成功 ${this.progress.succeeded}，失败 ${this.progress.failed}，跳过 ${this.progress.skipped}`,
        finishedAt: new Date().toISOString(),
      });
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

  get isRunning(): boolean {
    return this.running;
  }

  markSkipped(count: number): void {
    this.emit({ skipped: this.progress.skipped + count });
  }
}

export const taggingJob = new TaggingJob();
