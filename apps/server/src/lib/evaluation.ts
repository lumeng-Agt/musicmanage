import { createHash } from 'node:crypto';
import { mapScene, isTargetPlaylist, normalizeIdentity, type SongItem, type TargetPlaylist, type Settings } from '@musicmanage/shared';
import { library } from './libraryService.js';
import { readData, writeData } from '../store/jsonStore.js';
import { journal } from '../jobs/journal.js';
import { personalizedPrompt } from '../ai/personalization.js';
import { chat } from '../ai/openaiClient.js';
import { buildUserPrompt, parseTagResponse, SYSTEM_PROMPT } from '../ai/prompt.js';

export interface EvaluationItem { song: SongItem; expected: TargetPlaylist[] }
export interface EvaluationRun {
  id: string; createdAt: string; mode: 'snapshot' | 'model'; model: string; promptVersion: string;
  state: 'running' | 'done' | 'interrupted'; items: Array<EvaluationItem & { predicted?: TargetPlaylist; before?: TargetPlaylist; error?: string }>;
  requests: number; tokens: number | null; promptTokens: number | null; completionTokens: number | null;
  latencyMs: number; inputPrice?: number; outputPrice?: number;
  datasetVersion?: string;
  baselineRunId?: string;
}
export function evaluate(items: EvaluationRun['items']) {
  const labeled = items.filter((i) => i.expected.length > 0);
  const correct = labeled.filter((i) => i.predicted && i.expected.includes(i.predicted)).length;
  const fixed = labeled.filter((i) => i.before && !i.expected.includes(i.before) && i.predicted && i.expected.includes(i.predicted)).length;
  const regressed = labeled.filter((i) => i.before && i.expected.includes(i.before) && i.predicted && !i.expected.includes(i.predicted)).length;
  const confusion: Record<string, number> = {};
  for (const item of labeled) if (!item.predicted || !item.expected.includes(item.predicted)) {
    const k = `${item.expected.join('/')} → ${item.predicted ?? '无结果'}`; confusion[k] = (confusion[k] ?? 0) + 1;
  }
  return { labeled: labeled.length, correct, accuracy: labeled.length ? correct / labeled.length : null,
    needsCorrection: labeled.length - correct, fixed, regressed, confusion };
}

export class EvaluationService {
  private running = false;
  private cancelled = false;
  get isRunning() { return this.running; }
  cancel() { this.cancelled = true; }
  async data() {
    const dataset = await readData<EvaluationItem[]>('evaluation-set.json', []);
    const runs = await readData<EvaluationRun[]>('evaluation-runs.json', []);
    const jobs = await journal.list();
    return { dataset, runs: runs.map((r) => ({ ...r, state: r.state === 'running' && jobs.find((j) => j.id === r.id)?.state !== 'running' ? 'interrupted' : r.state,
      metrics: evaluate(r.items), costUsd: r.promptTokens !== null && r.completionTokens !== null && r.inputPrice !== undefined && r.outputPrice !== undefined
        ? (r.promptTokens * r.inputPrice + r.completionTokens * r.outputPrice) / 1_000_000 : null })) };
  }
  async sample(count: number) {
    const groups = new Map<string, SongItem[]>();
    for (const song of await library.songs()) {
      const k = `${song.target_playlist ?? 'unset'}:${song.confidence ?? 'unset'}:${song.platform}`;
      const group = groups.get(k) ?? []; group.push(song); groups.set(k, group);
    }
    const old = await readData<EvaluationItem[]>('evaluation-set.json', []);
    const selected = new Map(old.map((i) => [i.song.id, i]));
    const limit = Math.max(50, Math.min(100, Math.floor(count) || 75));
    while (selected.size < limit && groups.size) {
      for (const [k, group] of groups) {
        const song = group.shift(); if (!song) { groups.delete(k); continue; }
        if (!selected.has(song.id)) selected.set(song.id, { song: structuredClone(song), expected: [] });
        if (selected.size >= limit) break;
      }
    }
    await writeData('evaluation-set.json', [...selected.values()]);
    return this.data();
  }
  async labels(items: Array<{ id: string; expected: TargetPlaylist[] }>) {
    if (!Array.isArray(items) || items.some((i) => typeof i.id !== 'string' || !Array.isArray(i.expected) || i.expected.some((s) => !isTargetPlaylist(s)))) throw new Error('评测标签格式无效');
    const labels = new Map(items.map((i) => [i.id, [...new Set(i.expected)]]));
    const dataset = await readData<EvaluationItem[]>('evaluation-set.json', []);
    for (const item of dataset) if (labels.has(item.song.id)) item.expected = labels.get(item.song.id)!;
    await writeData('evaluation-set.json', dataset); return this.data();
  }
  async start(settings: Settings, mode: 'snapshot' | 'model', prices: { inputPrice?: number; outputPrice?: number } = {}, resumeId?: string) {
    if (this.running) throw new Error('评测进行中');
    this.running = true; this.cancelled = false;
    let run: EvaluationRun;
    try {
      const runs = await readData<EvaluationRun[]>('evaluation-runs.json', []);
      const existing = resumeId ? runs.find((r) => r.id === resumeId) : undefined;
      if (resumeId && !existing) throw new Error('评测任务不存在');
      mode = existing?.mode ?? mode;

      const dataset = existing?.items ?? (await readData<EvaluationItem[]>('evaluation-set.json', [])).filter((i) => i.expected.length);
      if (!dataset.length) throw new Error('请先为评测曲目选择可接受场景');
      if (mode === 'model' && !settings.ai.apiKey.trim()) throw new Error('请先配置 AI 接口');
      const systemPrompt = await personalizedPrompt(SYSTEM_PROMPT, dataset.map((i) => i.song.id), dataset.map((i) => normalizeIdentity(`${i.song.title}|${i.song.artist}`)));
      const promptVersion = createHash('sha256').update(systemPrompt + JSON.stringify(settings.preferences ?? {})).digest('hex').slice(0, 12);
      if (existing && (existing.model !== settings.ai.model || existing.promptVersion !== promptVersion)) throw new Error('模型、个人样本或规则已变化，请发起新评测');
      const id = resumeId ?? await journal.start('evaluation', dataset.map((i) => i.song));
      if (resumeId) await journal.resume(resumeId);
      const current = new Map((await library.songs()).map((s) => [s.id, s]));
      const signature = (items: EvaluationItem[]) => createHash('sha256').update(JSON.stringify(items.map((i) => ({ id: i.song.id, title: i.song.title, artist: i.song.artist, expected: i.expected.slice().sort() })).sort((a, b) => a.id.localeCompare(b.id)))).digest('hex').slice(0, 12);
      const version = signature(dataset);
      const baseline = [...runs].reverse().find((r) => r.state === 'done' && signature(r.items) === version);
      run = existing ?? { id, createdAt: new Date().toISOString(), mode, model: settings.ai.model,
        promptVersion, state: 'running',
        items: dataset.map((i) => ({ ...structuredClone(i), before: baseline?.items.find((b) => b.song.id === i.song.id)?.predicted ?? current.get(i.song.id)?.target_playlist })), requests: 0, tokens: 0, promptTokens: 0, completionTokens: 0,
        latencyMs: 0, ...prices };
      run.datasetVersion ??= version;
      if (!existing) run.baselineRunId = baseline?.id;
      run.state = 'running';
      const save = async () => {
        const saved = await readData<EvaluationRun[]>('evaluation-runs.json', []);
        await writeData('evaluation-runs.json', [...saved.filter((r) => r.id !== id), run].slice(-40));
      };
      await save();
      void (async () => {
        const started = Date.now();
        try {
          for (const item of run.items) {
            if (this.cancelled) break;
            if (item.predicted) { await journal.item(id, item.song.id, 'done'); continue; }
            let usageReported = mode === 'snapshot';
            try {
              await journal.item(id, item.song.id, 'running');
              if (mode === 'snapshot') item.predicted = current.get(item.song.id)?.target_playlist;
              else {
                run.requests++;
                const response = await chat(settings.ai, [{ role: 'system', content: systemPrompt }, { role: 'user', content: buildUserPrompt([item.song]) }], {
                  maxTokens: 2048, timeoutMs: 120_000, onUsage: (usage) => {
                    usageReported = true;
                    run.tokens = run.tokens === null || usage.total_tokens === undefined ? null : run.tokens + usage.total_tokens;
                    run.promptTokens = run.promptTokens === null || usage.prompt_tokens === undefined ? null : run.promptTokens + usage.prompt_tokens;
                    run.completionTokens = run.completionTokens === null || usage.completion_tokens === undefined ? null : run.completionTokens + usage.completion_tokens;
                  },
                });
                const tag = parseTagResponse(response, [item.song.id]).tags.get(item.song.id);
                if (!tag) throw new Error('结果未通过校验');
                item.predicted = mapScene(tag, settings.preferences);
              }
              item.error = undefined;
              await journal.item(id, item.song.id, item.predicted ? 'done' : 'invalid', item.predicted ? undefined : '曲目尚无分类');
            } catch (error) {
              if (!usageReported) { run.tokens = null; run.promptTokens = null; run.completionTokens = null; }
              item.error = (error as Error).message; await journal.item(id, item.song.id, 'failed', item.error);
            }
            await save();
          }
          run.state = this.cancelled ? 'interrupted' : 'done';
          await journal.finish(id, this.cancelled ? 'cancelled' : 'done', '评测结果已保存，未修改曲库');
        } catch (error) { run.state = 'interrupted'; await journal.finish(id, 'failed', (error as Error).message); }
        finally { run.latencyMs += Date.now() - started; await save(); this.running = false; }
      })().catch((error) => { this.running = false; console.error('评测保存失败', error); });
      return { started: true, id };
    } catch (error) { this.running = false; throw error; }
  }
}
export const evaluation = new EvaluationService();
