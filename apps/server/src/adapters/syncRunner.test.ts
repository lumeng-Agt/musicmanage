/**
 * 同步执行器的行为测试。
 *
 * 用假适配器驱动完整流程，验证真正容易写错的几件事：
 * 分批大小、批间隔、失败重试、以及「计数不能重复」。
 *
 * 这些用真实平台账号很难测（不可能故意让它失败），
 * 所以必须用可编程的假适配器把边界情况逼出来。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Settings, SyncPlan } from '@musicmanage/shared';
import type { PlatformPlaylist } from '@musicmanage/shared';
import { SyncRunner } from '../sync/syncRunner.js';
import type {
  AddTracksResult,
  LoginQr,
  LoginState,
  MusicPlatformAdapter,
} from './types.js';

const settings: Settings = {
  ai: { baseUrl: '', apiKey: '', model: '', batchSize: 10, temperature: 0.2 },
  sync: { chunkSize: 10, throttleMs: 0, maxRetries: 2 },
  review: { lastfmApiKey: '', searchProvider: 'none', searchApiKey: '', timeoutMs: 8000 },
};

function makePlan(scene: 'focus', count: number): SyncPlan {
  const tracks = Array.from({ length: count }, (_, i) => ({
    id: `s${i}`,
    platformTrackId: `t${i}`,
    title: `Track ${i}`,
    artist: 'A',
  }));
  return {
    willCreate: [
      { playlist: scene, playlistName: '专注', tracks } as SyncPlan['willCreate'][number],
    ],
    skipped: [],
    totalTracks: count,
    guardrails: [],
    generatedAt: new Date().toISOString(),
  } as SyncPlan;
}

/** 可编程假适配器：记录调用，按脚本返回结果或抛错 */
class FakeAdapter implements MusicPlatformAdapter {
  readonly platform = 'netease' as const;
  readonly displayName = '假平台';
  readonly implemented = true;
  readonly capabilities = {
    qrLogin: false,
    pullPlaylists: true,
    createPlaylist: true,
    addTracks: true,
  };

  createCalls = 0;
  addCalls: string[][] = [];
  existingPlaylists: PlatformPlaylist[] = [];
  /** 每次 addTracks 的行为脚本，用完则默认全成功 */
  script: Array<'ok' | 'throw' | 'reject-all' | 'partial'> = [];

  async login(): Promise<LoginQr> {
    return { qrBase64: '', key: 'k', expiresInSeconds: 300 };
  }
  async pollQr(): Promise<{ status: 'confirmed'; login: LoginState }> {
    return { status: 'confirmed', login: { loggedIn: true } };
  }
  async checkLoginStatus(): Promise<LoginState> {
    return { loggedIn: true, nickname: 'tester' };
  }
  async logout(): Promise<void> {}
  async getUserPlaylists(): Promise<PlatformPlaylist[]> {
    return this.existingPlaylists;
  }
  async getPlaylistTracks(): Promise<never[]> {
    return [];
  }
  async createPlaylist(name: string) {
    this.createCalls += 1;
    return { playlistId: 'p1', name };
  }
  async addTracksToPlaylist(_id: string, ids: string[]): Promise<AddTracksResult> {
    this.addCalls.push(ids);
    const step = this.script.shift() ?? 'ok';
    if (step === 'throw') throw new Error('网络抖动');
    if (step === 'reject-all') {
      return { added: [], rejected: ids.map((id) => ({ trackId: id, reason: '风控拦截' })) };
    }
    if (step === 'partial') {
      const half = Math.floor(ids.length / 2);
      return {
        added: ids.slice(0, half),
        rejected: ids.slice(half).map((id) => ({ trackId: id, reason: '部分拒绝' })),
      };
    }
    return { added: [...ids], rejected: [] };
  }
}

describe('SyncRunner 分批与计数', () => {
  it('按 chunkSize 切批，每首只写一次', async () => {
    const runner = new SyncRunner();
    const adapter = new FakeAdapter();
    const plan = makePlan('focus', 25);

    const result = await runner.run(adapter, plan, settings, { reuseExisting: false });

    assert.equal(result.state, 'done');
    // 25 首 / 每批 10 → 3 批
    assert.equal(adapter.addCalls.length, 3);
    assert.deepEqual(
      adapter.addCalls.map((b) => b.length),
      [10, 10, 5],
    );
    // 拼接后应当正好是原始 25 首，无重复
    const all = adapter.addCalls.flat();
    assert.equal(all.length, 25);
    assert.equal(new Set(all).size, 25);
    assert.equal(result.trackAdded, 25);
    assert.equal(result.trackFailed, 0);
  });

  it('全部成功时不新建同名副本（复用已有歌单）', async () => {
    const runner = new SyncRunner();
    const adapter = new FakeAdapter();
    adapter.existingPlaylists = [
      {
        id: 'existing-1',
        name: '专注',
        platform: 'netease',
        trackCount: 3,
        fetchedAt: new Date().toISOString(),
      },
    ];

    const result = await runner.run(adapter, makePlan('focus', 5), settings);

    assert.equal(adapter.createCalls, 0, '应复用而不是新建');
    assert.equal(result.playlists[0].created, false);
    assert.equal(result.playlists[0].platformPlaylistId, 'existing-1');
    assert.equal(result.trackAdded, 5);
  });
});

describe('SyncRunner 失败处理', () => {
  it('单批抛错后重试，且成功率与失败数正确', async () => {
    const runner = new SyncRunner();
    const adapter = new FakeAdapter();
    // 第一批第一次抛错，第二次成功
    adapter.script = ['throw', 'ok'];

    const result = await runner.run(adapter, makePlan('focus', 10), settings, {
      reuseExisting: false,
    });

    assert.equal(adapter.addCalls.length, 2, '应重试一次');
    assert.equal(result.trackAdded, 10);
    assert.equal(result.trackFailed, 0, '重试成功不应记失败');
  });

  it('重试耗尽后只记一次失败，不按尝试次数重复累加', async () => {
    const runner = new SyncRunner();
    const adapter = new FakeAdapter();
    // maxRetries=2 → 最多 3 次尝试，全部失败
    adapter.script = ['throw', 'throw', 'throw'];

    const result = await runner.run(adapter, makePlan('focus', 10), settings, {
      reuseExisting: false,
    });

    assert.equal(adapter.addCalls.length, 3, '应是 1 次 + 2 次重试');
    // 关键：10 首失败，绝不能变成 30
    assert.equal(result.trackFailed, 10, `失败数应为 10，实际 ${result.trackFailed}`);
    assert.equal(result.trackAdded, 0);
    assert.equal(result.state, 'failed');
  });

  it('批次被全量拒绝时同样不应重复计数', async () => {
    const runner = new SyncRunner();
    const adapter = new FakeAdapter();
    adapter.script = ['reject-all', 'reject-all', 'reject-all'];

    const result = await runner.run(adapter, makePlan('focus', 8), settings, {
      reuseExisting: false,
    });

    assert.equal(result.trackFailed, 8, `失败数应为 8，实际 ${result.trackFailed}`);
    assert.equal(result.trackAdded, 0);
  });

  it('部分成功时成功与失败分别计数', async () => {
    const runner = new SyncRunner();
    const adapter = new FakeAdapter();
    adapter.script = ['partial'];

    const result = await runner.run(adapter, makePlan('focus', 10), settings, {
      reuseExisting: false,
    });

    // 一半成功一半被拒
    assert.equal(result.trackAdded, 5, `成功应为 5，实际 ${result.trackAdded}`);
    assert.equal(result.trackFailed, 5, `失败应为 5，实际 ${result.trackFailed}`);
  });
});

describe('SyncRunner 护栏', () => {
  it('取消后停止写入后续批次', async () => {
    const runner = new SyncRunner();
    const adapter = new FakeAdapter();
    // 第一批时发起取消
    const originalAdd = adapter.addTracksToPlaylist.bind(adapter);
    adapter.addTracksToPlaylist = async (id, ids) => {
      runner.cancel();
      return originalAdd(id, ids);
    };

    const result = await runner.run(adapter, makePlan('focus', 30), settings, {
      reuseExisting: false,
    });

    assert.equal(result.state, 'cancelled');
    assert.equal(adapter.addCalls.length, 1, '取消后不应继续写第二批');
    assert.equal(result.trackAdded, 10, '已写入的应保留');
  });

  it('未接通的适配器拒绝执行（不假装成功）', async () => {
    const runner = new SyncRunner();
    const adapter = new FakeAdapter();
    Object.defineProperty(adapter, 'implemented', { value: false });

    await assert.rejects(
      () => runner.run(adapter, makePlan('focus', 5), settings),
      /尚未接通/,
    );
  });

  it('空计划不产生任何平台调用', async () => {
    const runner = new SyncRunner();
    const adapter = new FakeAdapter();
    const emptyPlan = { ...makePlan('focus', 0), willCreate: [], totalTracks: 0 } as SyncPlan;

    const result = await runner.run(adapter, emptyPlan, settings, { reuseExisting: false });

    assert.equal(adapter.addCalls.length, 0);
    assert.equal(adapter.createCalls, 0);
    assert.equal(result.trackAdded, 0);
  });
});
