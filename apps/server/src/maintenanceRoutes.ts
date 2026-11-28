import type { FastifyInstance } from 'fastify';
import { DEFAULT_PREFERENCES, mapScene, identityCandidates, recordingKey } from '@musicmanage/shared';
import { library } from './lib/libraryService.js';
import { loadSettings, readData, writeData } from './store/jsonStore.js';
import { acousticMetadata, preview } from './ai/musicMetadata.js';
import { validateTag } from './ai/prompt.js';
import type { CalibrationSample } from './ai/personalization.js';
import { journal } from './jobs/journal.js';
export async function registerMaintenanceRoutes(app: FastifyInstance) {
  const ok = <T>(data: T) => ({ ok: true, data });
  app.get('/api/maintenance/context', async () => {
    const state = await library.get(); const settings = await loadSettings();
    return ok({ lastPull: state.lastPull, preferences: settings.preferences ?? DEFAULT_PREFERENCES, calibration: await readData<CalibrationSample[]>('calibration.json', []),
      candidates: identityCandidates(state.songs).map((g) => g.map((s) => ({ id: s.id, title: s.title, artist: s.artist, album: s.album, durationMs: s.durationMs, platform: s.platform, recordingGroup: s.recordingGroup }))) });
  });
  app.get<{ Params: { id: string } }>('/api/songs/:id/preview', async (request, reply) => {
    const song = (await library.songs()).find((s) => s.id === request.params.id);
    if (!song) return reply.code(404).send({ message: '曲目不存在' });
    try { return ok(await preview(song)); }
    catch (error) { return ok({ url: null, seconds: 30, message: `预览暂不可用：${(error as Error).message}` }); }
  });
  app.post<{ Params: { id: string } }>('/api/songs/:id/acoustics', async (request, reply) => {
    const song = (await library.songs()).find((s) => s.id === request.params.id);
    if (!song) return reply.code(404).send({ message: '曲目不存在' });
    const acoustics = await acousticMetadata(song); await library.saveAcoustics(song.id, acoustics); return ok(acoustics);
  });
  app.post<{ Body: { id: string; remove?: boolean } }>('/api/calibration', async (request, reply) => {
    if ((await journal.list()).some((j) => j.state === 'running')) return reply.code(409).send({ message: '请等待当前任务结束，再修改校准样本' });
    const body = request.body ?? {}; const samples = await readData<CalibrationSample[]>('calibration.json', []);
    const rest = samples.filter((s) => s.id !== body.id);
    if (!body.remove) {
      const song = (await library.songs()).find((s) => s.id === body.id);
      if (!song?.humanReviewed || !song.target_playlist || !validateTag(song)) return reply.code(400).send({ message: '请先人工确认并补齐能量、人声、节奏、语种、情绪和曲风，再选为校准样本' });
      if (mapScene(song, (await loadSettings()).preferences) !== song.target_playlist) return reply.code(400).send({ message: '听感字段与选定场景不一致，请先调整字段或规则，再保存校准样本' });
      const key = recordingKey(song);
      if (samples.some((s) => s.id !== song.id && key && recordingKey(s.song) === key)) return reply.code(400).send({ message: '同一录音已存在校准样本' });
      if (rest.length >= 8) return reply.code(400).send({ message: '最多保留 8 首典型校准样本，请先移除不再需要的示例' });
      rest.push({ id: song.id, song: structuredClone(song), selectedAt: new Date().toISOString() });
    }
    await writeData('calibration.json', rest); return ok(rest);
  });
  app.post<{ Body: { ids: string[]; confirmed?: boolean; unlink?: boolean } }>('/api/recordings/link', async (request, reply) => {
    const body = request.body;
    if (!body?.confirmed || !Array.isArray(body.ids) || body.ids.length > 20) return reply.code(400).send({ message: '请确认所选曲目为同一录音版本，或确认解除关联' });
    await library.linkRecordings(body.ids, body.unlink); return ok({ linked: true });
  });
  app.get<{ Querystring: { kind?: 'ai' | 'review'; batchId?: string } }>('/api/jobs/estimate', async (request) => {
    const settings = await loadSettings(); const p = { ...DEFAULT_PREFERENCES, ...settings.preferences };
    const songs = (await library.songs()).filter((s) => (!request.query.batchId || s.pullBatchId === request.query.batchId) && !s.humanReviewed && (request.query.kind === 'review' ? s.confidence === 'low' : s.status !== 'done'));
    const calls = request.query.kind === 'review' ? songs.length : Math.ceil(songs.length / settings.ai.batchSize);
    const inputTokens = songs.length * (request.query.kind === 'review' ? 1000 : 200) + calls * 1500;
    const outputTokens = songs.length * 200;
    return ok({ songs: songs.length, calls, concurrency: request.query.kind === 'review' ? p.reviewConcurrency : 1, seconds: Math.ceil(calls * p.secondsPerSong / (request.query.kind === 'review' ? p.reviewConcurrency : 1)), inputTokens, outputTokens,
      costUsd: p.inputPrice || p.outputPrice ? (inputTokens * p.inputPrice + outputTokens * p.outputPrice) / 1e6 : null, note: '按经验 token 和调用耗时估算，实际用量、重试与数据源请求另计' });
  });
}
