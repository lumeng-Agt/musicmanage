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
  for (const name of ['jobs.json', 'sync-plans.json', 'sync-runs.json', 'evaluation-set.json', 'evaluation-runs.json', 'calibration.json']) await store.writeData(name, []);
  await store.writeData('playlist-library.json', {});
  await store.writeData('analysis-cache.json', {});
  await store.saveSettings(store.DEFAULT_SETTINGS);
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
  async addTracksToPlaylist(id: string, ids: string[]): Promise<{ added: string[]; rejected: Array<{ trackId: string; reason: string }> }> {
    this.adds++; for (const track of ids) this.remote.get(id)!.add(track);
    if (this.timeoutAfterAdd) { this.timeoutAfterAdd = false; throw new Error('写入响应超时'); }
    return { added: ids, rejected: [] };
  }
}
const settings = { ...store.DEFAULT_SETTINGS, sync: { chunkSize: 2, throttleMs: 0, maxRetries: 1 } };

describe('长期维护与个性化', () => {
  it('增量批次跨重启保留，重复拉取只标记真正新增', async () => {
    await library.replaceFromPlatform([song('a')], []);
    await library.replaceFromPlatform([song('a'), song('b')], []);
    const state = await new LibraryService().get();
    assert.deepEqual(state.lastPull?.addedIds, ['b']);
    assert.equal(filterSongs(state.songs, { filters: { pullBatchId: state.lastPull!.id } }).length, 1);
    await library.replaceFromPlatform([song('a'), song('b')], []);
    assert.deepEqual((await library.get()).lastPull?.addedIds, []);
  });
  it('跨平台仅强匹配折叠，人工关联的一次改判和撤销同时覆盖两个来源', async () => {
    const { groupRecordings, recordingKey } = await import('@musicmanage/shared');
    const a = song('a', { title: 'Same', album: 'Album', durationMs: 120000 });
    const b = song('b', { ...a, id: 'b', platform: 'qq', platformTrackId: 'b' });
    assert.equal(groupRecordings([a, b]).length, 1);
    assert.equal(groupRecordings([a, { ...b, album: 'Live' }]).length, 2);
    assert.equal(recordingKey({ ...a, album: undefined }), null);
    await library.replaceFromPlatform([a, b], []);
    await library.updateSong('a', { target_playlist: 'hype' });
    assert.ok((await library.songs()).every((s) => s.target_playlist === 'hype'));
    await library.undo(); assert.ok((await library.songs()).every((s) => s.target_playlist === 'focus'));
    await library.updateSong('a', { humanReviewed: true });
    assert.ok((await library.songs()).every((s) => s.humanReviewed));
    await library.undo(); assert.ok((await library.songs()).every((s) => !s.humanReviewed));
    await library.linkRecordings(['a', 'b'], true);
    assert.equal(groupRecordings(await library.songs()).length, 2);
  });
  it('排序确定且不丢曲目，规则开关实际改变专注边界', async () => {
    const { sortPlaylist, mapScene, DEFAULT_PREFERENCES } = await import('@musicmanage/shared');
    const rows = [5, 1, 4, 2, 3].map((energy) => song(String(energy), { energy: energy as SongItem['energy'] }));
    assert.deepEqual(sortPlaylist(rows, 'energy').map((s) => s.energy), [1, 2, 3, 4, 5]);
    assert.deepEqual(sortPlaylist(rows, 'arc').map((s) => s.energy), [1, 3, 5, 4, 2]);
    assert.deepEqual(rows.map((s) => s.energy), [5, 1, 4, 2, 3]);
    const quiet = song('q', { vocal_density: 'low' });
    assert.notEqual(mapScene(quiet), 'focus');
    assert.equal(mapScene(quiet, { ...DEFAULT_PREFERENCES, allowLowVocals: true }), 'focus');
  });
  it('增量同步只包含选择的曲目，按能量生成写入顺序', async () => {
    await library.replaceFromPlatform([song('a', { energy: 2 }), song('b'), song('excluded')], []);
    const adapter = new FakeAdapter(); const sync = new SafeSync();
    const plan = await sync.prepare(adapter, settings, { songIds: ['a', 'b'], sortPreset: 'energy' });
    assert.deepEqual(plan.willCreate[0].tracks.map((s) => s.id), ['b', 'a']);
    await sync.run(adapter, plan.planId!);
    assert.deepEqual([...adapter.remote.values()][0] && [...[...adapter.remote.values()][0]], ['b', 'a']);
  });
  it('跨平台同录音只调用一次模型，缓存复用且提示变化后失效', async (t) => {
    const { TaggingJob } = await import('../ai/tagging.js');
    const { analysisKey } = await import('../ai/personalization.js');
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
      calls++; const body = JSON.parse(String(init.body));
      const ids = [...body.messages.at(-1).content.matchAll(/^\d+\.\s+id=([^ |]+)/gm)].map((m: RegExpMatchArray) => m[1]);
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results: ids.map((id) => ({ id, language: 'zh', vocal_density: 'none', energy: 1, bpm_feel: 'slow', mood: ['温和', '平静'], sub_genre: '器乐', is_experimental: false, confidence: 'medium', reason: '测试' })) }) } }] }));
    });
    const a = song('a', { title: 'Same', album: 'Album', durationMs: 120000 });
    const b = { ...a, id: 'b', platform: 'qq' as const, platformTrackId: 'b' };
    const applied: string[] = [];
    const config = { ...settings, ai: { ...settings.ai, baseUrl: 'http://fake/v1', apiKey: 'test' } };
    const job = new TaggingJob();
    await job.run([a, b], config, async (id) => { applied.push(id); });
    assert.equal(calls, 1); assert.deepEqual(applied, ['a', 'b']);
    await job.run([b], config, async () => {}); assert.equal(calls, 1);
    assert.notEqual(analysisKey(a, config, 'before'), analysisKey(a, config, 'after'));
  });
  it('校准示例排除评测曲目及跨平台别名，防止答案泄漏', async () => {
    const { personalizedPrompt } = await import('../ai/personalization.js');
    const { normalizeIdentity } = await import('@musicmanage/shared');
    const sample = song('sample', { title: 'Held out', humanReviewed: true });
    await store.writeData('calibration.json', [{ id: sample.id, song: sample, selectedAt: new Date().toISOString() }]);
    assert.ok((await personalizedPrompt('base')).includes('Held out'));
    assert.equal(await personalizedPrompt('base', ['sample']), 'base');
    assert.equal(await personalizedPrompt('base', [], [normalizeIdentity(`${sample.title}|${sample.artist}`)]), 'base');
  });
  it('联网采集有并发且不超过配置上限，全部曲目均被处理', async () => {
    let running = 0, peak = 0; const marked: string[] = [];
    const job = new WebReviewJob(async () => {
      running++; peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 15)); running--;
      return { hasSignal: false, evidence: { fetchedAt: new Date().toISOString(), hotComments: [], commentsScanned: 0, lyric: { available: false, lineCount: 0 }, lastfmTags: [], searchSnippets: [], sourcesUsed: [], warnings: [] } };
    });
    await job.run(['a','b','c','d','e'].map((id) => song(id)), { ...settings, preferences: { ...store.DEFAULT_SETTINGS.preferences!, reviewConcurrency: 2 } }, async () => {}, async (id) => { marked.push(id); });
    assert.equal(peak, 2); assert.equal(marked.length, 5); assert.equal(job.getProgress().processed, 5);
  });
  it('声学字段校验版本和范围，MusicBrainz 只补年份', async (t) => {
    const { acousticMetadata, sameRecording, safePreviewUrl } = await import('../ai/musicMetadata.js');
    const target = song('a', { acousticId: '12345678-1234-1234-1234-123456789abc' });
    assert.equal(safePreviewUrl('https://music.126.net.evil.example/a.mp3'), null);
    assert.equal(safePreviewUrl('http://m7.music.126.net/a.mp3'), 'https://m7.music.126.net/a.mp3');
    assert.equal(sameRecording(target, { title: `${target.title} Live`, artists: [target.artist] }), false);
    let wrong = false;
    t.mock.method(globalThis, 'fetch', async (url: string) => new Response(JSON.stringify(url.includes('musicbrainz') ? { recordings: [{ title: target.title, 'artist-credit': [{ name: target.artist }], 'first-release-date': '2001-06-01' }] } : url.endsWith('audio-features') ? { tempo: 174, energy: 0.9, valence: 3 } : { trackTitle: wrong ? 'wrong version' : target.title, artists: [{ name: target.artist }] })));
    const result = await acousticMetadata(target);
    assert.equal(result!.bpm, 174); assert.equal(result!.energy, 0.9); assert.equal(result!.valence, undefined); assert.equal(result!.firstReleaseYear, 2001);
    wrong = true; await assert.rejects(() => acousticMetadata(target), /不符/);
  });
  it('网易云 SDK 永远只传 add，并把不确定的超时交回远端核对', async () => {
    const { NeteaseAdapter } = await import('../adapters/neteaseAdapter.js');
    const adapter = new NeteaseAdapter(); const requests: any[] = [];
    Object.assign(adapter, { api: { playlist_tracks: async (params: any) => { requests.push(params); return { body: { body: { code: 200 } } }; } } });
    assert.deepEqual((await adapter.addTracksToPlaylist('owned', ['a', 'b'])).added, ['a', 'b']);
    assert.equal(requests[0].op, 'add'); assert.equal(requests[0].pid, 'owned'); assert.equal(requests[0].tracks, 'a,b');
    Object.assign(adapter, { api: { playlist_tracks: async () => { throw new Error('ECONNRESET'); } } });
    await assert.rejects(() => adapter.addTracksToPlaylist('owned', ['a']), /ECONNRESET/);
    Object.assign(adapter, { api: { playlist_tracks: async () => ({ body: { code: 429 } }) } });
    await assert.rejects(() => adapter.addTracksToPlaylist('owned', ['a']), /429/);
  });
  it('校准入口要求人工确认且字段与场景一致；预算入口不调用外部服务', async (t) => {
    const full = song('a', { language: 'instrumental', bpm_feel: 'slow', mood: ['温和', '平静'], sub_genre: '器乐', is_experimental: false, reason: '人工试听', status: 'pending' });
    await library.replaceFromPlatform([full], []);
    let calls = 0; t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('不允许外部请求'); });
    const app = Fastify(); await registerRoutes(app);
    try {
      assert.equal((await app.inject({ method: 'POST', url: '/api/calibration', payload: { id: 'a' } })).statusCode, 400);
      const estimate = (await app.inject('/api/jobs/estimate?kind=ai')).json().data;
      assert.equal(estimate.songs, 1); assert.equal(estimate.costUsd, null); assert.equal(calls, 0);
      await library.updateSong('a', { target_playlist: 'hype' });
      assert.equal((await app.inject({ method: 'POST', url: '/api/calibration', payload: { id: 'a' } })).statusCode, 400);
      await library.updateSong('a', { target_playlist: 'focus' });
      assert.equal((await app.inject({ method: 'POST', url: '/api/calibration', payload: { id: 'a' } })).statusCode, 200);
      assert.equal((await store.readData<any[]>('calibration.json', [])).length, 1);
      assert.equal((await app.inject({ method: 'POST', url: '/api/calibration', payload: { id: 'a', remove: true } })).statusCode, 200);
      assert.equal((await store.readData<any[]>('calibration.json', [])).length, 0);
    } finally { await app.close(); }
  });
  it('同步记录持久保存，按账号与场景区分，失败曲目不归档', async () => {
    const { isSyncedToScene } = await import('@musicmanage/shared');
    await library.replaceFromPlatform([song('a'), song('b')], []);
    const adapter = new FakeAdapter();
    adapter.addTracksToPlaylist = async (id, ids) => { adapter.remote.get(id)!.add('a'); return { added: ids.filter((i) => i === 'a'), rejected: ids.filter((i) => i !== 'a').map((trackId) => ({ trackId, reason: '拒绝' })) }; };
    const sync = new SafeSync(); const plan = await sync.prepare(adapter, settings);
    await sync.run(adapter, plan.planId!);
    const rows = await new LibraryService().songs();
    assert.equal(isSyncedToScene(rows[0], 'account-a'), true);
    assert.equal(isSyncedToScene(rows[0], 'account-b'), false);
    assert.equal(isSyncedToScene({ ...rows[0], target_playlist: 'daily' }, 'account-a'), false);
    assert.equal(isSyncedToScene(rows[1], 'account-a'), false);
    // Simulate a pre-feature library: only the old audit survives.
    await store.saveLibrary({ ...(await library.get()), songs: rows.map(({ syncReceipts, ...row }) => row) });
    // The singleton is cleared through restore, as happens across a real restart.
    const snapshot = await store.snapshotLibrary('legacy-sync'); await library.restore(snapshot!);
    await new SafeSync().recover();
    const recovered = await library.songs();
    assert.equal(isSyncedToScene(recovered[0]), true); assert.equal(isSyncedToScene(recovered[1]), false);
  });
});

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
  it('按原歌单还原名称、成员和顺序，重复成员保留，失败刷新不覆盖快照', async () => {
    const { registerPlaylistRoutes } = await import('../playlistRoutes.js');
    const adapter = new FakeAdapter();
    adapter.playlists = [{ id: 'old-one', name: '原有通勤歌单', platform: 'netease', trackCount: 2, canAppend: true }, { id: 'old-two', name: '原有钢琴歌单', platform: 'netease', trackCount: 1, canAppend: false }];
    adapter.remote.set('old-one', new Set(['b', 'a'])); adapter.remote.set('old-two', new Set(['a']));
    await library.replaceFromPlatform([song('a', { personalTags: ['保留标签'], target_playlist: 'quirky' })], []);
    const app = Fastify(); await registerPlaylistRoutes(app, () => adapter);
    try {
      assert.equal((await app.inject({ method: 'POST', url: '/api/platforms/netease/playlist-library/restore' })).statusCode, 200);
      const catalog = (await app.inject('/api/platforms/netease/playlist-library')).json().data;
      assert.deepEqual(catalog.playlists.map((p: any) => p.name), ['原有通勤歌单', '原有钢琴歌单']);
      const first = (await app.inject('/api/platforms/netease/playlist-library/old-one')).json().data.songs;
      assert.deepEqual(first.map((s: SongItem) => s.id), ['b','a']); assert.equal(first[1].target_playlist, 'quirky');
      assert.deepEqual(first[1].personalTags, ['保留标签']);
      assert.equal((await app.inject('/api/platforms/netease/playlist-library/old-two')).json().data.songs[0].id, 'a');
      adapter.account = 'other-account'; assert.equal((await app.inject('/api/platforms/netease/playlist-library')).json().data, null); adapter.account = 'account-a';
      const before = await store.readData('playlist-library.json', {});
      adapter.getPlaylistTracks = async () => { throw new Error('读取失败'); };
      assert.equal((await app.inject({ method: 'POST', url: '/api/platforms/netease/playlist-library/restore' })).statusCode, 500);
      assert.deepEqual(await store.readData('playlist-library.json', {}), before);
      assert.equal(adapter.creates, 0); assert.equal(adapter.adds, 0);
    } finally { await app.close(); }
  });
  it('任意曲目可加入原歌单，去重且不改分类或场景绑定，拒绝不可写目标', async () => {
    await library.replaceFromPlatform([song('a', { target_playlist: undefined }), song('b', { target_playlist: 'quirky' })], []);
    const adapter = new FakeAdapter(); await adapter.createPlaylist('我原来的歌单'); adapter.remote.get('playlist-1')!.add('a');
    const sync = new SafeSync(); const plan = await sync.prepare(adapter, settings, { targetPlaylistId: 'playlist-1', songIds: ['a','b'] });
    assert.equal(plan.directTargetPlaylistId, 'playlist-1'); assert.equal(plan.totalTracks, 1); assert.equal(plan.willCreate[0].playlistName, '我原来的歌单');
    await sync.run(adapter, plan.planId!); assert.equal(adapter.creates, 1);
    assert.deepEqual([...adapter.remote.get('playlist-1')!], ['a','b']);
    assert.equal((await library.songs())[0].target_playlist, undefined); assert.equal((await library.songs())[1].target_playlist, 'quirky');
    assert.deepEqual(await store.readData('sync-bindings.json', {}), {});
    const repeated = await sync.prepare(adapter, settings, { targetPlaylistId: 'playlist-1', songIds: ['a','b'] });
    assert.equal(repeated.totalTracks, 0); assert.equal(repeated.targets?.length, 1);
    adapter.playlists[0].canAppend = false;
    await assert.rejects(() => sync.prepare(adapter, settings, { targetPlaylistId: 'playlist-1', songIds: ['b'] }), /可追加/);
    adapter.playlists[0].canAppend = true;
    await library.addSongs([song('c')]);
    const add = adapter.addTracksToPlaylist.bind(adapter);
    adapter.addTracksToPlaylist = async (_id, ids) => ({ added: [], rejected: ids.map((trackId) => ({ trackId, reason: '暂时拒绝' })) });
    const failed = await sync.prepare(adapter, settings, { targetPlaylistId: 'playlist-1', songIds: ['c'] });
    await sync.run(adapter, failed.planId!);
    const old = (await journal.list()).find((j) => j.planId === failed.planId)!;
    adapter.addTracksToPlaylist = add;
    const resumed = await sync.prepare(adapter, settings, { resumeJobId: old.id });
    assert.equal(resumed.directTargetPlaylistId, 'playlist-1');
    await sync.run(adapter, resumed.planId!);
    assert.ok(adapter.remote.get('playlist-1')!.has('c')); assert.equal(adapter.creates, 1);
  });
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
