import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { SongItem, PlatformPlaylist } from '@musicmanage/shared';
import type { MusicPlatformAdapter } from '../adapters/types.js';

const dir = await mkdtemp(join(tmpdir(), 'songline-reliability-'));
process.env.MUSICMANAGE_DATA_DIR = dir;
const store = await import('../store/jsonStore.js');
const { library, LibraryService } = await import('./libraryService.js');
const { SafeSync } = await import('../sync/safeSync.js');
const { journal, JobJournal } = await import('../jobs/journal.js');
const { evaluate, EvaluationService } = await import('./evaluation.js');
const { WebReviewJob } = await import('../ai/webReview.js');
const { default: Fastify } = await import('fastify');
const { registerRoutes } = await import('../routes.js');
const { computeStats, filterSongs } = await import('@musicmanage/shared');
after(async () => { await rm(dir, { recursive: true, force: true }); });
beforeEach(async () => {
  await store.saveLibrary(store.emptyLibrary());
  await library.clear();
  for (const name of ['jobs.json', 'sync-plans.json', 'sync-runs.json', 'evaluation-set.json', 'evaluation-runs.json']) await store.writeData(name, []);
  await store.writeData('sync-bindings.json', {});
});

const song = (id: string, patch: Partial<SongItem> = {}): SongItem => ({ id, platform: 'netease', platformTrackId: id,
  title: `曲目 ${id}`, artist: '歌手', status: 'done', energy: 1, vocal_density: 'none', target_playlist: 'focus', confidence: 'low', ...patch });

class FakeAdapter implements MusicPlatformAdapter {
  platform = 'netease' as const; displayName = '隔离假平台'; implemented = true;
  capabilities = { qrLogin: false, pullPlaylists: true, createPlaylist: true, addTracks: true };
  account = 'account-a'; creates = 0; adds = 0;
  playlists: PlatformPlaylist[] = [];
  remote = new Map<string, Set<string>>();
  timeoutAfterCreate = false; timeoutAfterAdd = false; cannotReadAfterAdd = false;
  async login() { return this.checkLoginStatus(); }
  async checkLoginStatus() { return { loggedIn: true, userId: this.account }; }
  async getUserPlaylists() { return this.playlists; }
  async getPlaylistTracks(id: string) {
    if (this.cannotReadAfterAdd && this.adds) throw new Error('远端核对失败');
    return [...(this.remote.get(id) ?? [])].map((id) => song(id));
  }
  async createPlaylist(name: string) {
    this.creates++; const id = `playlist-${this.creates}`;
    this.playlists.push({ id, name, platform: 'netease', trackCount: 0 }); this.remote.set(id, new Set());
    if (this.timeoutAfterCreate) { this.timeoutAfterCreate = false; throw new Error('创建响应超时'); }
    return { playlistId: id, name };
  }
  async addTracksToPlaylist(id: string, ids: string[]) {
    this.adds++; for (const track of ids) this.remote.get(id)!.add(track);
    if (this.timeoutAfterAdd) { this.timeoutAfterAdd = false; throw new Error('写入响应超时'); }
    return { added: ids, rejected: [] };
  }
}
const settings = { ...store.DEFAULT_SETTINGS, sync: { chunkSize: 2, throttleMs: 0, maxRetries: 1 } };

describe('曲库保护与人工复核', () => {
  it('重复拉取合并元信息，保留标签、ID、人工锁定和其它平台', async () => {
    await library.replaceFromPlatform([song('a'), song('q', { platform: 'qq' })], []);
    await library.updateSong('a', { target_playlist: 'hype', personalTags: ['雨天'], humanReviewed: true });
    await library.replaceFromPlatform([song('new-id', { platformTrackId: 'a', title: '更新歌名', energy: undefined, confidence: undefined })], []);
    const rows = await library.songs(); const a = rows.find((s) => s.id === 'a')!;
    assert.equal(rows.length, 2); assert.equal(a.title, '更新歌名'); assert.equal(a.target_playlist, 'hype');
    assert.equal(a.confidence, 'low'); assert.equal(a.assignmentLocked, true); assert.deepEqual(a.personalTags, ['雨天']);
  });
  it('并发改两首不会丢失其中一次写入，人工确认不篡改置信度', async () => {
    await library.replaceFromPlatform([song('a'), song('b')], []);
    await Promise.all([library.updateSong('a', { target_playlist: 'hype' }), library.updateSong('b', { target_playlist: 'daily' })]);
    const rows = await library.songs(); assert.equal(rows[0].target_playlist, 'hype'); assert.equal(rows[1].target_playlist, 'daily');
    assert.equal(computeStats(rows).lowConfidence, 2); assert.equal(computeStats(rows).needsReview, 0);
  });
  it('重算跳过锁定结果，显式解除锁定后才重新计算', async () => {
    await library.replaceFromPlatform([song('a')], []); await library.updateSong('a', { target_playlist: 'hype' });
    await library.remapAll(); assert.equal((await library.songs())[0].target_playlist, 'hype');
    await library.updateSong('a', { assignmentLocked: false }); await library.remapAll();
    assert.equal((await library.songs())[0].target_playlist, 'focus');
  });
  it('撤销可跨服务对象恢复最近改判，标签可被搜索', async () => {
    await library.replaceFromPlatform([song('a')], []); await library.updateSong('a', { target_playlist: 'daily', personalTags: ['通勤'] });
    assert.equal(filterSongs(await library.songs(), { filters: { search: '通勤' } }).length, 1);
    const fresh = new LibraryService(); await fresh.undo();
    assert.equal((await fresh.songs())[0].target_playlist, 'focus'); assert.equal((await fresh.songs())[0].humanReviewed ?? false, false);
  });
  it('损坏 JSON 不会变成空库或 Mock，可从快照恢复并留存损坏文件', async () => {
    await library.replaceFromPlatform([song('a')], []);
    const snapshot = await store.snapshotLibrary('test'); assert.ok(snapshot);
    await writeFile(store.STORAGE_PATHS.LIBRARY_FILE, '{broken', 'utf8');
    const fresh = new LibraryService(); await assert.rejects(() => fresh.ensureSeeded(), /损坏/);
    assert.equal(await readFile(store.STORAGE_PATHS.LIBRARY_FILE, 'utf8'), '{broken');
    await fresh.restore(snapshot!); assert.equal((await fresh.songs())[0].id, 'a');
    assert.ok((await store.listSnapshots()).some((s) => s.includes('before-restore')));
    await assert.rejects(() => fresh.restore('../settings.json'), /不存在/);
  });
  it('主动清空后重启仍然为空库，不重新填入 Mock', async () => {
    await library.clear(); const fresh = new LibraryService();
    assert.equal((await fresh.ensureSeeded()).seeded, false); assert.equal((await fresh.songs()).length, 0);
  });
  it('联网失败保留证据和错误，并可单独重试', async () => {
    await library.replaceFromPlatform([song('a')], []);
    await library.markReviewFailed('a', '上游 503');
    assert.equal((await library.webReviewCandidates()).length, 1);
    assert.equal((await library.songs())[0].reviewOutcome, 'failed');
  });
  it('撤销标签编辑不会回滚期间新完成的 AI 解析', async () => {
    await library.replaceFromPlatform([song('a')], []);
    await library.updateSong('a', { personalTags: ['通勤'] });
    await library.applyTag('a', { language: 'zh', vocal_density: 'medium', energy: 3, bpm_feel: 'mid', mood: ['轻快', '温和'], sub_genre: '流行', is_experimental: false, confidence: 'medium', reason: '模型结果' });
    await library.undo(); const restored = (await library.songs())[0];
    assert.equal(restored.energy, 3); assert.equal(restored.confidence, 'medium'); assert.equal(restored.personalTags, undefined);
  });
  it('证据不足、采集超时和模型校验失败分别记录，只有无证据时跳过模型', async () => {
    const evidence = { fetchedAt: new Date().toISOString(), hotComments: [], commentsScanned: 0, lyric: { available: true, lineCount: 20 }, lastfmTags: [], searchSnippets: [], sourcesUsed: [] as [], warnings: [] as string[] };
    const events: string[] = []; let calls = 0;
    const job = new WebReviewJob(async (s) => ({ evidence: { ...evidence, warnings: s.id === 'timeout' ? ['网易云采集超时'] : [] }, hasSignal: s.id === 'invalid' }),
      async () => { calls++; return '{}'; });
    await job.run([song('empty'), song('timeout'), song('invalid')], { ...settings, sync: { ...settings.sync, maxRetries: 0 } },
      async () => { throw new Error('不应成功'); }, async (id) => { events.push(`${id}:no_signal`); }, async (id, message) => { events.push(`${id}:${message.includes('校验') ? 'invalid' : 'failed'}`); });
    assert.deepEqual(events, ['empty:no_signal', 'timeout:failed', 'invalid:invalid']); assert.equal(calls, 1);
    assert.equal(job.getProgress().noSignal, 1); assert.equal(job.getProgress().failed, 2);
  });
});

describe('持久任务和同步边界', () => {
  it('HTTP 解析任务保留部分成功，恢复时只发送失败曲目；真实曲库禁止 reset', async (t) => {
    await library.replaceFromPlatform([song('a', { status: 'pending' }), song('b', { status: 'pending' })], []);
    await store.saveSettings({ ...settings, ai: { ...settings.ai, baseUrl: 'http://local-fake/v1', apiKey: 'test-only', model: 'fake' }, sync: { ...settings.sync, maxRetries: 0 } });
    const requests: string[][] = [];
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
      const input = JSON.parse(String(init.body));
      const ids = [...input.messages.at(-1).content.matchAll(/^\d+\.\s+id=([^ |]+)/gm)].map((m: RegExpMatchArray) => m[1]);
      requests.push(ids);
      const returned = requests.length === 1 ? ids.filter((id) => id !== 'b') : ids;
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results: returned.map((id) => ({ id, language: 'zh', vocal_density: 'medium', energy: 3, bpm_feel: 'mid', mood: ['轻快', '温和'], sub_genre: '流行', is_experimental: false, confidence: 'medium', reason: '假模型' })) }) } }] }), { headers: { 'Content-Type': 'application/json' } });
    });
    const app = Fastify(); await registerRoutes(app);
    try {
      const started = await app.inject({ method: 'POST', url: '/api/ai/run', payload: {} }); assert.equal(started.statusCode, 200);
      let job;
      for (let n = 0; n < 100; n++) { job = (await journal.list())[0]; if (job && job.state !== 'running') break; await new Promise((r) => setTimeout(r, 10)); }
      assert.equal(job!.state, 'failed'); assert.equal(job!.items.find((i) => i.id === 'a')!.state, 'done');
      assert.equal((await app.inject({ method: 'POST', url: `/api/jobs/${job!.id}/resume` })).statusCode, 200);
      for (let n = 0; n < 100; n++) { if ((await journal.list())[0].state !== 'running') break; await new Promise((r) => setTimeout(r, 10)); }
      assert.deepEqual(requests, [['a', 'b'], ['b']]); assert.equal((await journal.list())[0].state, 'done');
      const reset = await app.inject({ method: 'POST', url: '/api/maintenance/reset-mock' }); assert.equal(reset.statusCode, 403);
      assert.equal((await library.songs()).length, 2);
      const sync = await app.inject({ method: 'POST', url: '/api/sync/run', payload: { platform: 'netease', confirmed: true, planId: 'missing' } }); assert.equal(sync.statusCode, 409);
    } finally { await app.close(); }
  });
  it('重启后任务标为中断，继续时保留已完成项', async () => {
    const id = await journal.start('review', [song('a'), song('b')]);
    await journal.item(id, 'a', 'done'); await journal.item(id, 'b', 'running');
    const fresh = new JobJournal(); await fresh.recover();
    assert.equal((await fresh.list())[0].state, 'interrupted'); await fresh.resume(id);
    assert.equal((await fresh.list())[0].items[0].state, 'done');
    assert.equal((await fresh.list())[0].items[1].state, 'pending');
    await assert.rejects(() => fresh.start('ai', [song('c')]), /已有任务/);
    await fresh.finish(id, 'done'); assert.equal((await fresh.list())[0].state, 'failed');
  });
  it('计划按目标平台过滤，确认后只写对应平台的 ID', async () => {
    await library.replaceFromPlatform([song('a'), song('qq-id', { platform: 'qq' })], []);
    const adapter = new FakeAdapter(); const sync = new SafeSync();
    const plan = await sync.prepare(adapter, settings);
    assert.equal(plan.totalTracks, 1); assert.ok(plan.skipped.some((s) => s.id === 'qq-id'));
    const result = await sync.run(adapter, plan.planId!); assert.equal(result.trackAdded, 1);
    assert.deepEqual([...adapter.remote.values()][0], new Set(['a']));
    await assert.rejects(() => sync.run(adapter, plan.planId!), /已使用/);
  });
  it('曲库或账号变更后拒绝使用旧计划', async () => {
    await library.replaceFromPlatform([song('a')], []); const adapter = new FakeAdapter(); const sync = new SafeSync();
    const plan = await sync.prepare(adapter, settings); await library.updateSong('a', { personalTags: ['夜晚'] });
    await assert.rejects(() => sync.run(adapter, plan.planId!), /曲库已变化/); assert.equal(adapter.creates, 0);
    const next = await sync.prepare(adapter, settings); adapter.account = 'another';
    await assert.rejects(() => sync.run(adapter, next.planId!), /账号已变化/);
  });
  it('添加已成功但响应超时，先核对远端，避免重复发送', async () => {
    await library.replaceFromPlatform([song('a'), song('b')], []); const adapter = new FakeAdapter(); adapter.timeoutAfterAdd = true;
    const sync = new SafeSync(); const plan = await sync.prepare(adapter, settings);
    assert.equal((await sync.run(adapter, plan.planId!)).trackAdded, 2); assert.equal(adapter.adds, 1);
    const repeat = await sync.prepare(adapter, settings); assert.equal(repeat.totalTracks, 0); assert.equal(adapter.creates, 1);
  });
  it('创建响应超时后可发现新建歌单，恢复时不重复新建', async () => {
    await library.replaceFromPlatform([song('a')], []); const adapter = new FakeAdapter(); adapter.timeoutAfterCreate = true;
    const sync = new SafeSync(); const plan = await sync.prepare(adapter, settings);
    await assert.rejects(() => sync.run(adapter, plan.planId!), /创建响应超时/);
    const job = (await journal.list())[0]; const recovered = await sync.prepare(adapter, settings, { resumeJobId: job.id });
    assert.equal(recovered.willCreate[0].action, 'append');
    await sync.run(adapter, recovered.planId!); assert.equal(adapter.creates, 1); assert.equal(adapter.adds, 1);
  });
  it('任务登记后、首个同步检查点前重启，仍可恢复且校验账号', async () => {
    await library.replaceFromPlatform([song('a')], []); const adapter = new FakeAdapter(); const sync = new SafeSync();
    const plan = await sync.prepare(adapter, settings);
    const id = await journal.start('sync', [song('a')], 'netease', { accountId: plan.accountId, planId: plan.planId });
    await journal.recover();
    adapter.account = 'wrong-account'; await assert.rejects(() => sync.prepare(adapter, settings, { resumeJobId: id }), /账号/);
    adapter.account = 'account-a'; const restored = await sync.prepare(adapter, settings, { resumeJobId: id });
    await sync.run(adapter, restored.planId!); assert.equal(adapter.creates, 1); assert.equal(adapter.adds, 1);
  });
  it('超时且远端核对失败时暂停，不盲目重发', async () => {
    await library.replaceFromPlatform([song('a')], []); const adapter = new FakeAdapter(); adapter.timeoutAfterAdd = true; adapter.cannotReadAfterAdd = true;
    const sync = new SafeSync(); const plan = await sync.prepare(adapter, settings);
    await assert.rejects(() => sync.run(adapter, plan.planId!), /核对失败/); assert.equal(adapter.adds, 1);
    const job = (await journal.list())[0]; assert.equal(job.state, 'failed'); assert.equal(job.items[0].state, 'running');
  });
  it('同名歌单必须明确选择，不自动复用或再建一份', async () => {
    await library.replaceFromPlatform([song('a')], []); const adapter = new FakeAdapter();
    await adapter.createPlaylist('Songline · 专注 / 留白');
    const sync = new SafeSync(); const first = await sync.prepare(adapter, settings);
    // Use the actual generated name so this test is independent of scene display wording.
    adapter.playlists[0].name = first.willCreate[0].playlistName;
    const plan = await sync.prepare(adapter, settings); assert.equal(plan.willCreate[0].requiresTargetSelection, true);
    await assert.rejects(() => sync.run(adapter, plan.planId!), /同名/); assert.equal(adapter.adds, 0);
    const chosen = await sync.prepare(adapter, settings, { choices: { focus: adapter.playlists[0].id } });
    await sync.run(adapter, chosen.planId!); assert.equal(adapter.creates, 1);
  });
});

describe('评测指标与数据隔离', () => {
  it('可接受多场景，计入无结果，并分别报告纠正和退步', () => {
    const result = evaluate([
      { song: song('a'), expected: ['daily', 'hype'], before: 'focus', predicted: 'hype' },
      { song: song('b'), expected: ['focus'], before: 'focus', predicted: 'daily' },
      { song: song('c'), expected: ['midnight'] },
    ]);
    assert.equal(result.correct, 1); assert.equal(result.needsCorrection, 2); assert.equal(result.fixed, 1); assert.equal(result.regressed, 1);
  });
  it('抽样不伪造人工标签，当前结果评测不修改曲库', async () => {
    await library.replaceFromPlatform([song('a'), song('b', { target_playlist: 'hype' })], []);
    const evaluation = new EvaluationService(); const sampled = await evaluation.sample(75);
    assert.ok(sampled.dataset.every((i) => i.expected.length === 0));
    await evaluation.labels([{ id: 'a', expected: ['focus'] }]);
    const before = JSON.stringify(await library.get()); await evaluation.start(settings, 'snapshot');
    for (let n = 0; evaluation.isRunning && n < 100; n++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(evaluation.isRunning, false); const result = await evaluation.data();
    assert.equal(result.runs[0].metrics.accuracy, 1); assert.equal(result.runs[0].requests, 0);
    assert.equal(JSON.stringify(await library.get()), before);
  });
  it('同一评测集的结果快照可比较联网复核或人工改判前后', async () => {
    await library.replaceFromPlatform([song('a')], []);
    const evaluation = new EvaluationService(); await evaluation.sample(75); await evaluation.labels([{ id: 'a', expected: ['daily'] }]);
    await evaluation.start(settings, 'snapshot');
    while (evaluation.isRunning) await new Promise((r) => setTimeout(r, 10));
    await library.updateSong('a', { target_playlist: 'daily' }); await evaluation.start(settings, 'snapshot');
    while (evaluation.isRunning) await new Promise((r) => setTimeout(r, 10));
    const runs = (await evaluation.data()).runs; assert.equal(runs[1].metrics.fixed, 1); assert.equal(runs[1].baselineRunId, runs[0].id);
  });
  it('模型评测失败后只重试失败项，已成功项不重复调用 API', async () => {
    await library.replaceFromPlatform([song('a'), song('b')], []);
    const calls = new Map<string, number>();
    const server = createServer(async (req, res) => {
      let raw = ''; for await (const part of req) raw += part;
      const input = JSON.parse(raw); const id = /id=([^ |]+)/.exec(input.messages.at(-1).content)![1];
      calls.set(id, (calls.get(id) ?? 0) + 1);
      if (id === 'a' && calls.get(id) === 1) { res.writeHead(503); res.end('timeout'); return; }
      const tag = { id, language: 'zh', vocal_density: 'medium', energy: 3, bpm_feel: 'mid', mood: ['轻快', '温和'], sub_genre: '流行', is_experimental: false, confidence: 'medium', reason: '隔离假模型' };
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results: [tag] }) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const address = server.address(); assert.ok(address && typeof address !== 'string');
      const config = { ...settings, ai: { ...settings.ai, baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'test-only', model: 'fake' } };
      const evaluation = new EvaluationService(); await evaluation.sample(75); await evaluation.labels([{ id: 'a', expected: ['daily'] }, { id: 'b', expected: ['daily'] }]);
      const before = JSON.stringify(await library.get()); const { id } = await evaluation.start(config, 'model');
      while (evaluation.isRunning) await new Promise((r) => setTimeout(r, 10));
      assert.equal((await journal.list()).find((j) => j.id === id)!.state, 'failed');
      await evaluation.start(config, 'model', {}, id);
      while (evaluation.isRunning) await new Promise((r) => setTimeout(r, 10));
      assert.equal(calls.get('a'), 2); assert.equal(calls.get('b'), 1);
      const result = (await evaluation.data()).runs[0]; assert.equal(result.metrics.accuracy, 1); assert.equal(result.requests, 3);
      assert.equal(result.tokens, null, '失败请求未提供用量时不得虚报总费用');
      assert.equal(JSON.stringify(await library.get()), before);
    } finally { await new Promise<void>((r) => server.close(() => r())); }
  });
});
