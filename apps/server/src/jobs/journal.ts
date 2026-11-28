import { randomUUID } from 'node:crypto';
import { readData, writeData } from '../store/jsonStore.js';

export type ItemState = 'pending' | 'running' | 'done' | 'no_signal' | 'failed' | 'invalid' | 'skipped';
export interface JobRecord {
  id: string;
  kind: 'ai' | 'review' | 'sync' | 'evaluation';
  state: 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';
  createdAt: string;
  updatedAt: string;
  items: Array<{ id: string; title: string; state: ItemState; message?: string }>;
  platform?: 'netease' | 'qq';
  accountId?: string;
  planId?: string;
  message?: string;
}

/** 所有状态变更先落盘；重启后 running 变为 interrupted，由用户选择继续。 */
export class JobJournal {
  private chain: Promise<unknown> = Promise.resolve();
  private async edit<T>(fn: (jobs: JobRecord[]) => T): Promise<T> {
    const next = this.chain.then(async () => {
      const jobs = await readData<JobRecord[]>('jobs.json', []);
      const result = fn(jobs);
      await writeData('jobs.json', jobs.slice(-100));
      return result;
    });
    this.chain = next.catch(() => undefined);
    return next;
  }
  async recover(): Promise<void> {
    await this.edit((jobs) => { for (const job of jobs) if (job.state === 'running') {
      job.state = 'interrupted'; job.message = '服务已重启，可继续未完成项';
    } });
  }
  async list(): Promise<JobRecord[]> { await this.chain; return readData('jobs.json', []); }
  async start(kind: JobRecord['kind'], songs: Array<{ id: string; title: string }>, platform?: JobRecord['platform'], context: { accountId?: string; planId?: string } = {}): Promise<string> {
    return this.edit((jobs) => {
      if (jobs.some((j) => j.state === 'running')) throw new Error('已有任务运行中，请完成或停止后再开始');
      const id = randomUUID(); const now = new Date().toISOString();
      jobs.push({ id, kind, state: 'running', createdAt: now, updatedAt: now, platform, ...context,
        items: songs.map((s) => ({ id: s.id, title: s.title, state: 'pending' })) });
      return id;
    });
  }
  async item(jobId: string, id: string, state: ItemState, message?: string): Promise<void> {
    await this.edit((jobs) => {
      const job = jobs.find((j) => j.id === jobId); const item = job?.items.find((i) => i.id === id);
      if (!job || !item) throw new Error('任务或曲目不存在');
      item.state = state; item.message = message; job.updatedAt = new Date().toISOString();
    });
  }
  async finish(id: string, state: JobRecord['state'], message?: string): Promise<void> {
    await this.edit((jobs) => {
      const job = jobs.find((j) => j.id === id); if (!job) return;
      job.state = state; job.message = message; job.updatedAt = new Date().toISOString();
      if (state === 'done') {
        for (const item of job.items) if (item.state === 'pending' || item.state === 'running') {
          item.state = 'failed'; item.message = '结果缺失，等待重试';
        }
        if (job.items.some((i) => i.state === 'failed' || i.state === 'invalid')) job.state = 'failed';
      }
    });
  }
  async resume(id: string): Promise<void> {
    await this.edit((jobs) => {
      if (jobs.some((j) => j.state === 'running')) throw new Error('已有任务运行中');
      const job = jobs.find((j) => j.id === id);
      if (!job || job.kind === 'sync') throw new Error('任务不存在或需要重新预览同步计划');
      job.state = 'running';
      for (const item of job.items) if (!['done', 'no_signal', 'skipped'].includes(item.state)) { item.state = 'pending'; item.message = undefined; }
    });
  }
}
export const journal = new JobJournal();
