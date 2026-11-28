/**
 * 核心链路冒烟测试：不依赖任何外部账号，验证全套 API 契约。
 *
 * 用法（推荐：对隔离实例跑，绝不碰真实曲库）：
 *   MUSICMANAGE_DATA_DIR=/tmp/mm-smoke PORT=8788 tsx src/index.ts   # 先起隔离后端
 *   SMOKE_BASE=http://127.0.0.1:8788 pnpm --filter @musicmanage/server smoke
 *
 * 若确实要对着默认 8787 跑，必须先确认那里是权且可弃的实例，
 * 并设置 MUSICMANAGE_SMOKE_ALLOW_RESET=1（否则脚本会拒绝执行）。
 */
export {};

import { guardDestructiveReset as guardReset, abortWithGuide } from './guard-reset.js';

const BASE = process.env.SMOKE_BASE ?? 'http://127.0.0.1:8787';

let passed = 0;
let failed = 0;

async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${(error as Error).message}`);
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      // 冒烟测试跑完即退出，不复用连接，避免 Windows 上残留 socket 触发 libuv 断言
      Connection: 'close',
      ...(init?.headers ?? {}),
    },
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(`${path} -> ${response.status}: ${text.slice(0, 200)}`);
  return body as T;
}

console.log(`\n核心链路冒烟测试 @ ${BASE}\n`);

// 数据保护闸门：本脚本会 reset-mock，绝不能对着真实曲库跑（见 guard-reset.mjs）
const verdict = await guardReset(BASE);
if (!verdict.allowed) abortWithGuide(verdict, '冒烟测试');

// 从干净的内置 Mock 开始，避免上一轮导入的数据影响断言
await api('/api/maintenance/reset-mock', { method: 'POST' });

await check('GET /api/health 返回已交付阶段', async () => {
  const body = await api('/api/health');
  assert(body.ok === true, 'ok 应为 true');
  assert(body.phase === 4, `phase 应为 4（四阶段均已交付），实际 ${body.phase}`);
});

await check('GET /api/songs 返回 20 首 Mock 与统计', async () => {
  const body = await api('/api/songs');
  assert(body.data.songs.length >= 20, `曲目数应 >= 20，实际 ${body.data.songs.length}`);
  assert(body.data.stats.total === body.data.songs.length, '统计总数应与曲目数一致');
  // 未归类的曲目（新导入）不进任何场景桶，因此场景合计 = 总数 - 未归类数
  const unclassified = body.data.songs.filter((s: any) => !s.target_playlist).length;
  const sceneTotal = body.data.stats.buckets.reduce((s: number, b: any) => s + b.total, 0);
  assert(
    sceneTotal === body.data.stats.total - unclassified,
    `场景合计 ${sceneTotal} 应等于已归类数 ${body.data.stats.total - unclassified}`,
  );
});

await check('五张主歌单均有 >0 曲目（Mock 覆盖完整性）', async () => {
  const body = await api('/api/songs');
  for (const bucket of body.data.stats.buckets) {
    assert(bucket.total > 0, `场景 ${bucket.id} 为空`);
  }
});

await check('PATCH 改判为 quirky 成功且标记 manual', async () => {
  const list = await api('/api/songs');
  const target = list.data.songs.find((s: any) => s.target_playlist === 'daily');
  assert(target, '找不到 daily 曲目');
  const body = await api(`/api/songs/${target.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ target_playlist: 'quirky' }),
  });
  assert(body.data.target_playlist === 'quirky', '改判未生效');
  assert(body.data.analysisSource === 'manual', '来源应标记为 manual');
  await api(`/api/songs/${target.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ target_playlist: 'daily' }),
  });
});

await check('PATCH 非法场景被拒绝', async () => {
  const list = await api('/api/songs');
  const id = list.data.songs[0].id;
  const response = await fetch(`${BASE}/api/songs/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target_playlist: 'not-a-scene' }),
  });
  assert(response.status === 400, `应返回 400，实际 ${response.status}`);
});

await check('POST /api/import 纯文本导入 + 去重', async () => {
  const content = '晴天 - 周杰伦\n不存在的歌 - 试点歌手\n\n新歌 - 新歌手';
  const first = await api('/api/import', {
    method: 'POST',
    body: JSON.stringify({ content, format: 'text' }),
  });
  assert(first.data.added.length === 2, `首次导入应新增 2 首，实际 ${first.data.added.length}`);
  assert(first.data.duplicates === 1, `应去重 1 首，实际 ${first.data.duplicates}`);
  const second = await api('/api/import', {
    method: 'POST',
    body: JSON.stringify({ content, format: 'text' }),
  });
  assert(second.data.added.length === 0, '重复导入不应新增');
});

await check('POST /api/import JSON 导入带 platformTrackId', async () => {
  const content = JSON.stringify([{ title: 'Smoke Test Track', artist: 'CI', id: 'sink-999' }]);
  const body = await api('/api/import', {
    method: 'POST',
    body: JSON.stringify({ content, format: 'json', platform: 'netease' }),
  });
  const added = body.data.added.find((s: any) => s.title === 'Smoke Test Track');
  assert(added, '未找到导入的曲目');
  assert(added.platformTrackId === 'sink-999', 'platformTrackId 未保留');
  assert(added.platform === 'netease', 'platform 未保留');
});

await check('POST /api/sync/run 无确认计划被拒绝', async () => {
  const response = await fetch(`${BASE}/api/sync/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'netease' }) });
  assert(response.status === 400, '未经预览确认不能执行同步');
});

await check('POST /api/songs/remap 用规则重算归类', async () => {
  const body = await api('/api/songs/remap', { method: 'POST' });
  assert(typeof body.data.remapped === 'number', 'remapped 应为数字');
  for (const song of body.data.songs) {
    if (!song.energy || !song.vocal_density) continue;
    assert(song.target_playlist, `曲目 ${song.title} 缺少归类`);
  }
});

await check('GET /api/export/:format 三种格式可用', async () => {
  for (const format of ['txt', 'csv', 'json']) {
    const response = await fetch(`${BASE}/api/export/${format}`);
    assert(response.ok, `${format} 导出失败`);
    const text = await response.text();
    assert(text.length > 0, `${format} 导出为空`);
  }
  const txt = await (await fetch(`${BASE}/api/export/txt?scene=focus`)).text();
  assert(txt.split('\n').length > 0, '按场景导出为空');
  const lines = txt.trim().split('\n');
  for (const line of lines) assert(line.includes(' - '), `导出行缺少分隔符: ${line}`);
});

await check('GET /api/platforms 报告两个平台均已接通', async () => {
  const body = await api('/api/platforms');
  assert(body.data.length === 2, '应返回 2 个平台');
  for (const p of body.data) {
    assert(p.implemented === true, `${p.platform} 在 Phase 3/4 应已接通`);
    assert(p.capabilities.createPlaylist === true, '应声明新建歌单能力');
    assert(p.capabilities.addTracks === true, '应声明写入曲目能力');
    // 红线：适配器绝不暴露删除能力
    assert(!('deletePlaylist' in p.capabilities), '不应存在删除歌单能力');
    assert(!('removeTracks' in p.capabilities), '不应存在移除曲目能力');
  }
});

await check('GET /api/platforms/netease/status 不抛 500', async () => {
  const body = await api('/api/platforms/netease/status');
  assert(body.data.implemented === true, 'netease 应已接通');
  assert(typeof body.data.loggedIn === 'boolean', '应返回登录态');
});

await check('GET/PUT /api/settings 往返且 Key 绝不回传', async () => {
  // 先备份真实设置，测完原样恢复：冒烟测试不该留下 example.com 这种假地址
  const backup = (await api('/api/settings')).data;

  const updated = await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      ai: { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-smoke-secret', model: 'smoke-model' },
      sync: { chunkSize: 30, throttleMs: 1000, maxRetries: 2 },
    }),
  });
  // Phase 2 起改为结构性剔除：响应里连 apiKey 这个键都不存在
  assert(!('apiKey' in updated.data.ai), 'Key 字段不应出现在响应中');
  assert(updated.data.ai.apiKeySet === true, '应标记 Key 已设置');
  assert(updated.data.ai.model === 'smoke-model', '模型名未保存');

  const reread = await api('/api/settings');
  assert(reread.data.ai.model === 'smoke-model', '设置未持久化');
  assert(!('apiKey' in reread.data.ai), '重新读取时 Key 字段仍不应出现');
  assert(!JSON.stringify(reread.data).includes('sk-smoke-secret'), 'Key 泄露到响应中');

  const cleared = await api('/api/settings/apikey', { method: 'DELETE' });
  assert(cleared.data.ai.apiKeySet === false, 'Key 未被清除');

  // 恢复原配置（apiKey: '' 表示保持当前为空，与原状态一致）
  await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      ai: {
        baseUrl: backup.ai.baseUrl,
        model: backup.ai.model,
        batchSize: backup.ai.batchSize,
        temperature: backup.ai.temperature,
        apiKey: '',
      },
      sync: backup.sync,
    }),
  });
});

await check('POST /api/settings/test-ai 在无 Key 时给出可读错误', async () => {
  const body = await api('/api/settings/test-ai', { method: 'POST' });
  assert(body.data.ok === false, '无 Key 时不应通过');
  assert(body.data.message.length > 0, '应有错误说明');
});

await check('POST /api/maintenance/reset-mock 恢复 20 首', async () => {
  const body = await api('/api/maintenance/reset-mock', { method: 'POST' });
  assert(body.data.songs.length === 20, `应恢复 20 首，实际 ${body.data.songs.length}`);
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
// 用 exitCode 而非 process.exit()，让运行时自行收尾
process.exitCode = failed === 0 ? 0 : 1;
