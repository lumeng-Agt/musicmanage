/**
 * 响应解包单元测试。
 *
 * 目的：把「库的真实返回结构」固化成测试，防止以后改适配器时
 * 又退回扁平假设（这个 bug 只在真实网络请求下暴露，
 * 没有真账号时极难发现，所以必须用实测样本锁住）。
 *
 * 注意：这里**直接 import 适配器里的实现**，不再复制一份逻辑，
 * 否则测试和实现会各自漂移，等于没测。
 *
 * 样本全部来自对 @neteasecloudmusicapienhanced/api v4.41.1 的真实调用。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cookieFromResponse,
  describeError,
  isSuccessCode,
  unwrap,
} from './neteaseAdapter.js';

describe('unwrap：双层包装解包', () => {
  it('解出 body 内的业务数据', () => {
    const real = {
      status: 200,
      body: { data: { code: 200, unikey: 'abc-123' }, code: 200 },
      cookie: ['NMTID=xxx; Max-Age=315360000'],
    };
    assert.equal(unwrap<{ data: { unikey: string } }>(real).data.unikey, 'abc-123');
  });

  it('没有 body 包装时原样返回（防御性）', () => {
    const flat = { code: 200, playlist: { id: 42 } };
    assert.equal(unwrap<{ playlist: { id: number } }>(flat).playlist.id, 42);
  });

  it('null 不会崩', () => {
    assert.equal(unwrap(null), null);
  });
});

describe('cookieFromResponse：凭证提取', () => {
  it('数组形态只取分号前的键值', () => {
    const real = { cookie: ['MUSIC_U=token123; Max-Age=1296000; Path=/', 'NMTID=abc; Path=/'] };
    assert.equal(cookieFromResponse(real), 'MUSIC_U=token123; NMTID=abc');
  });

  it('字符串形态原样返回', () => {
    assert.equal(cookieFromResponse({ cookie: 'MUSIC_U=token' }), 'MUSIC_U=token');
  });

  it('缺失时返回空串', () => {
    assert.equal(cookieFromResponse({}), '');
    assert.equal(cookieFromResponse(null), '');
  });
});

describe('describeError：对象异常归一化', () => {
  it('库抛出的普通对象（非 Error）也能读出信息', () => {
    // 真实样本：调用 playlist_track_add 未登录时抛出的形状
    const thrown = {
      status: 301,
      body: { code: 301, message: '系统错误', data: null },
      cookie: [],
    };
    const text = describeError(thrown);
    assert.match(text, /系统错误/);
    assert.match(text, /301/);
  });

  it('标准 Error 直接取 message', () => {
    assert.equal(describeError(new Error('网络超时')), '网络超时');
  });

  it('字符串异常直接返回', () => {
    assert.equal(describeError('炸了'), '炸了');
  });

  it('只有 code 没有 message 时仍可读', () => {
    assert.match(describeError({ body: { code: 400 } }), /400/);
  });

  it('undefined 不崩', () => {
    assert.equal(describeError(undefined), '未知错误');
  });
});

describe('isSuccessCode：业务码判定', () => {
  it('200 与 201 都算成功（新建歌单返回 200，加歌可能 201）', () => {
    assert.equal(isSuccessCode(200), true);
    assert.equal(isSuccessCode(201), true);
  });

  it('其他码不算成功', () => {
    for (const code of [301, 400, 401, 502, 0, null, undefined, '200']) {
      assert.equal(isSuccessCode(code), false, `code=${String(code)} 不应判为成功`);
    }
  });
});
