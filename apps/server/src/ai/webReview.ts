/**
 * Phase 2.5：低置信度歌曲联网复核编排器。
 *
 * 与 Phase 2 批量打标的区别：
 * - 批量打标是 N 首共用一次 LLM 调用（省 token）
 * - 复核是**每首单独一次调用**（每首的证据都不一样，合批会串味）
 *
 * 流程（逐首，可取消）：
 *   采集外部情报 → 有信号才调 LLM → 写回标签 + 证据快照
 *
 * 关键取舍：
 * - 采集不到任何有效信号时**不调 LLM**，直接标记复核过但保留 low。
 *   这样既省钱，又不会让模型在零信息下乱猜一个高置信度。
 * - 单首失败不影响整体，计入 failed 继续跑下一首。
 */
import type { ReviewEvidence, Settings, SongItem } from '@musicmanage/shared';
import { personalizedPrompt } from './personalization.js';
import { DEFAULT_PREFERENCES } from '@musicmanage/shared';
import { chat } from './openaiClient.js';
import { collectEvidence, formatEvidence } from './evidence.js';
import {
  buildReviewPrompt,
  parseTagResponse,
  REVIEW_SYSTEM_PROMPT,
  type TagResult,
} from './prompt.js';
import type { JobState } from './tagging.js';

export interface ReviewProgress {
  state: JobState;
  total: number;
  processed: number;
  succeeded: number;
  /** 采集不到有效情报、跳过 LLM 的数量 */
  noSignal: number;
  failed: number;
  currentTitle: string | null;
  message: string;
  startedAt: string | null;
  finishedAt: string | null;
  errors: Array<{ title: string; message: string }>;
  /** 最近一首的证据摘要，供 UI 实时展示 */
  lastEvidence: { title: string; sources: string[] } | null;
}

type Listener = (progress: ReviewProgress) => void;

const emptyProgress = (): ReviewProgress => ({
  state: 'idle',
  total: 0,
  processed: 0,
  succeeded: 0,
  noSignal: 0,
  failed: 0,
  currentTitle: null,
  message: '尚未开始',
  startedAt: null,
  finishedAt: null,
  errors: [],
  lastEvidence: null,
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 复核写回的内容：标签 + 证据，由 libraryService 落地 */
export interface ReviewPayload {
  tag: TagResult;
  evidence: ReviewEvidence;
}

export class WebReviewJob {
  constructor(private readonly collect: typeof collectEvidence = collectEvidence, private readonly request: typeof chat = chat) {}
  private progress: ReviewProgress = emptyProgress();
  private listeners = new Set<Listener>();
  private cancelled = false;
  private running = false;

  getProgress(): ReviewProgress {
    return { ...this.progress };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getProgress());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<ReviewProgress>): void {
    this.progress = { ...this.progress, ...patch };
    for (const listener of this.listeners) {
      try {
        listener(this.getProgress());
      } catch {
        // 订阅者异常不影响任务
      }
    }
  }

  cancel(): void {
    if (this.running) {
      this.cancelled = true;
      this.emit({ message: '正在停止：当前曲目结束后退出' });
    }
  }

  /**
   * 执行复核。
   * @param songs 待复核的曲目（调用方已按 confidence === 'low' 筛好）
   * @param settings 当前设置（含 Last.fm / 搜索配置）
   * @param persist 写回单曲，由 libraryService 提供
   */
  async run(
    songs: SongItem[],
    settings: Settings,
    persist: (id: string, payload: ReviewPayload) => Promise<void>,
    markNoSignal?: (id: string, evidence: ReviewEvidence) => Promise<void>,
    onFailed?: (id: string, message: string, evidence?: ReviewEvidence) => Promise<void>,
  ): Promise<ReviewProgress> {
    if (this.running) throw new Error('已有复核任务在运行');
    this.running = true;
    this.cancelled = false;

    this.progress = {
      ...emptyProgress(),
      state: 'running',
      total: songs.length,
      message: `开始联网复核 ${songs.length} 首`,
      startedAt: new Date().toISOString(),
    };
    this.emit({});

    let systemPrompt: string;
    try { systemPrompt = await personalizedPrompt(REVIEW_SYSTEM_PROMPT); }
    catch (error) { this.running = false; throw error; }
    const maxAttempts = Math.max(1, settings.sync.maxRetries + 1);

    try {
      const processSong = async (index: number) => {
        if (this.cancelled) return;
        const song = songs[index];
        this.emit({
          currentTitle: song.title,
          message: `(${index + 1}/${songs.length}) 正在采集：${song.title}`,
        });

        try {
          // ---- 1. 采集外部情报 ----
          const { evidence, hasSignal } = await this.collect(song, settings);

          this.emit({
            lastEvidence: {
              title: song.title,
              sources: evidence.sourcesUsed,
              warnings: evidence.warnings,
            } as ReviewProgress['lastEvidence'],
          });

          // ---- 2. 无有效情报：不浪费 LLM 调用 ----
          if (!hasSignal) {
            const failures = evidence.warnings.filter((w) => /超时|失败|HTTP [45]|fetch failed|ECONN|ETIMEDOUT/i.test(w));
            if (failures.length) {
              await onFailed?.(song.id, `情报源请求失败，可重试：${failures.join('；')}`, evidence);
              this.emit({ processed: this.progress.processed + 1, failed: this.progress.failed + 1, message: `${song.title}：情报源暂不可用` });
              return;
            }
            // 仍要落库标记「查过了」，否则下次一键复核会反复选中同一批
            if (markNoSignal) await markNoSignal(song.id, evidence);
            this.emit({
              processed: this.progress.processed + 1,
              noSignal: this.progress.noSignal + 1,
              message: `(${index + 1}/${songs.length}) ${song.title}：外部情报无有效内容，保持原判`,
            });
            return;
          }

          // ---- 3. 有情报才调 LLM，失败重试 ----
          let attempt = 0;
          let applied = false;
          let lastError = '';

          while (attempt < maxAttempts && !applied) {
            attempt += 1;
            try {
              const content = await this.request(
                settings.ai,
                [
                  { role: 'system', content: systemPrompt },
                  {
                    role: 'user',
                    content: buildReviewPrompt([
                      {
                        id: song.id,
                        title: song.title,
                        artist: song.artist,
                        album: song.album,
                        durationMs: song.durationMs,
                        evidenceText: formatEvidence(evidence),
                      },
                    ]),
                  },
                ],
                { timeoutMs: 120_000, maxTokens: 2048 },
              );

              const { tags } = parseTagResponse(content, [song.id]);
              const tag = tags.get(song.id);

              if (tag) {
                await persist(song.id, { tag, evidence });
                applied = true;
              } else {
                lastError = '复核结果未通过校验';
              }
            } catch (error) {
              lastError = (error as Error).message;
              if (attempt < maxAttempts) {
                await sleep(Math.min(8000, 700 * 2 ** (attempt - 1)));
              }
            }
          }

          if (applied) {
            this.emit({
              processed: this.progress.processed + 1,
              succeeded: this.progress.succeeded + 1,
              message: `(${index + 1}/${songs.length}) ${song.title}：已复核`,
            });
          } else {
            // 校验失败也要保留证据：采集是花了时间和请求的，
            // 用户点开详情应该能看到「查到了什么」，哪怕标签没被更新。
            await onFailed?.(song.id, lastError || '复核失败', evidence);
            this.emit({
              processed: this.progress.processed + 1,
              failed: this.progress.failed + 1,
              errors: [
                ...this.progress.errors,
                { title: song.title, message: lastError || '未知原因' },
              ].slice(-8),
              message: `(${index + 1}/${songs.length}) ${song.title}：失败（已保留采集证据）`,
            });
          }
        } catch (error) {
          await onFailed?.(song.id, (error as Error).message);
          // 采集阶段整体失败（理论上已被内层吞掉，这里兜底）
          this.emit({
            processed: this.progress.processed + 1,
            failed: this.progress.failed + 1,
            errors: [
              ...this.progress.errors,
              { title: song.title, message: (error as Error).message },
            ].slice(-8),
            message: `(${index + 1}/${songs.length}) ${song.title}：采集失败`,
          });
        }

        // 逐首之间有间隔，避免请求过密
        if (index < songs.length - 1 && !this.cancelled) {
          await sleep(Math.max(200, settings.sync.throttleMs));
        }
      };
      let cursor = 0;
      const concurrency = Math.max(1, Math.min(4, Math.floor(settings.preferences?.reviewConcurrency ?? DEFAULT_PREFERENCES.reviewConcurrency)));
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (cursor < songs.length && !this.cancelled) { const index = cursor++; await processSong(index); }
      }));

      this.emit({
        state: this.cancelled ? 'cancelled' : 'done',
        currentTitle: null,
        message: `完成：复核 ${this.progress.succeeded} 首，无有效情报 ${this.progress.noSignal} 首，失败 ${this.progress.failed} 首`,
        finishedAt: new Date().toISOString(),
      });
      return this.getProgress();
    } catch (error) {
      this.emit({
        state: 'failed',
        currentTitle: null,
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
}

export const webReviewJob = new WebReviewJob();
