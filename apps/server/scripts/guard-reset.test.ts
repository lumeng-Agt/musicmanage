/**
 * 数据保护闸门的回归测试。
 *
 * 这组测试对应一次真实事故：冒烟测试连到用户实例跑了 reset-mock，
 * 把 1383 首已打标曲库覆盖成 20 首 Mock，打标结果无法从平台恢复。
 *
 * 闸门的核心契约是「安全失败」：拿不准时必须拒绝，而不是放行。
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { guardDestructiveReset } from './guard-reset.js';

const realFetch = globalThis.fetch;
const BASE = 'http://127.0.0.1:8787';

/** 用假 fetch 模拟后端的 /api/songs 响应 */
function mockSongs(handler: () => Response | Promise<Response>) {
  globalThis.fetch = (async () => handler()) as typeof fetch;
}

const jsonOf = (songs: Array<{ id: string }>) =>
  new Response(JSON.stringify({ ok: true, data: { songs } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

describe('guardDestructiveReset', () => {
  beforeEach(() => {
    delete process.env.MUSICMANAGE_ALLOW_RESET;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.MUSICMANAGE_ALLOW_RESET;
  });

  it('真实曲库 -> 拒绝', async () => {
    mockSongs(() => jsonOf([{ id: 'netease-1' }, { id: 'netease-2' }]));
    const verdict = await guardDestructiveReset(BASE);
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.count, 2);
    assert.match(verdict.reason, /真实曲库/);
  });

  it('真实曲库混少量 mock -> 仍拒绝', async () => {
    mockSongs(() => jsonOf([{ id: 'mock-focus-01' }, { id: 'netease-1' }]));
    const verdict = await guardDestructiveReset(BASE);
    assert.equal(verdict.allowed, false);
    assert.match(verdict.reason, /真实曲库/);
  });

  it('全部内置 mock -> 放行', async () => {
    mockSongs(() => jsonOf([{ id: 'mock-focus-01' }, { id: 'mock-hype-01' }]));
    const verdict = await guardDestructiveReset(BASE);
    assert.equal(verdict.allowed, true);
    assert.equal(verdict.count, 2);
  });

  it('空库 -> 放行', async () => {
    mockSongs(() => jsonOf([]));
    const verdict = await guardDestructiveReset(BASE);
    assert.equal(verdict.allowed, true);
    assert.match(verdict.reason, /空库/);
  });

  /**
   * 这条锁住第一版闸门的真实缺陷：
   * 把 /api 前缀写错导致 404，而 404 的空 body 被当成「空库」放行。
   */
  it('接口 404 -> 拒绝（曾经的 bug：被误判为空库而放行）', async () => {
    mockSongs(() => new Response('Not Found', { status: 404 }));
    const verdict = await guardDestructiveReset(BASE);
    assert.equal(verdict.allowed, false);
    assert.match(verdict.reason, /HTTP 404/);
  });

  it('接口 500 -> 拒绝', async () => {
    mockSongs(() => new Response('boom', { status: 500 }));
    const verdict = await guardDestructiveReset(BASE);
    assert.equal(verdict.allowed, false);
  });

  it('网络异常 -> 拒绝', async () => {
    globalThis.fetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;
    const verdict = await guardDestructiveReset(BASE);
    assert.equal(verdict.allowed, false);
    assert.match(verdict.reason, /无法读取曲库/);
  });

  it('响应结构异常（缺少 data.songs）-> 拒绝', async () => {
    mockSongs(
      () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const verdict = await guardDestructiveReset(BASE);
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.count, -1);
  });

  it('base 带 /api 后缀也能正确请求', async () => {
    let requested = '';
    globalThis.fetch = (async (url: string) => {
      requested = String(url);
      return jsonOf([{ id: 'mock-a' }]);
    }) as unknown as typeof fetch;

    await guardDestructiveReset('http://127.0.0.1:8787/api');
    assert.equal(requested, 'http://127.0.0.1:8787/api/songs');
  });

  it('base 不带 /api 后缀时自动补上', async () => {
    let requested = '';
    globalThis.fetch = (async (url: string) => {
      requested = String(url);
      return jsonOf([{ id: 'mock-a' }]);
    }) as unknown as typeof fetch;

    await guardDestructiveReset('http://127.0.0.1:8787/');
    assert.equal(requested, 'http://127.0.0.1:8787/api/songs');
  });

  it('显式 MUSICMANAGE_ALLOW_RESET=1 -> 跳过检查直接放行', async () => {
    process.env.MUSICMANAGE_ALLOW_RESET = '1';
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return jsonOf([]);
    }) as unknown as typeof fetch;

    const verdict = await guardDestructiveReset(BASE);
    assert.equal(verdict.allowed, true);
    assert.equal(called, false, '放行时不应发起探测请求');
    assert.match(verdict.reason, /显式放行/);
  });
});
