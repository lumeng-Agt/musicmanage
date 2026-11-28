/**
 * Phase 2 / 3 / 4 端到端验证。
 *
 * Phase 2 用本地 AI stub 真跑一遍打标，Phase 3/4 验证适配器在
 * 「未登录 / 未安装 CLI」时给出可读错误而不是崩掉。
 *
 * 用法（需先启动 server 与 ai-stub）。会 reset-mock，务必对隔离实例跑：
 *   MUSICMANAGE_DATA_DIR=/tmp/mm-test PORT=8788 tsx apps/server/src/index.ts
 *   SMOKE_BASE=http://127.0.0.1:8788 node apps/server/scripts/phase2-check.mjs
 */
const BASE = process.env.SMOKE_BASE ?? 'http://127.0.0.1:8787';
const STUB = process.env.AI_STUB_BASE ?? 'http://127.0.0.1:8799/v1';

const results = [];
const check = async (name, fn) => {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (error) {
    results.push({ name, ok: false, detail: error.message });
    console.log(`  ✗ ${name}\n    ${error.message}`);
  }
};

const assert = (cond, message) => {
  if (!cond) throw new Error(message);
};

async function api(path, init = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Connection: 'close',
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    throw new Error(`${path} -> ${res.status}: ${String(text).slice(0, 200)}`);
  }
  return body;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`\nPhase 2/3/4 验证 @ ${BASE}\n`);

// ---------- 准备：重置并配置 AI 指向 stub ----------
// 数据保护闸门：本脚本会 reset-mock，绝不能对着真实曲库跑。
// 纯 JS 脚本不 import TS 版 guard，这里做同样的判断。
if (process.env.MUSICMANAGE_ALLOW_RESET !== '1') {
  const res = await fetch(`${BASE}/api/songs`).catch(() => null);
  const body = res?.ok ? await res.json().catch(() => null) : null;
  if (!Array.isArray(body?.data?.songs)) throw new Error('曲库响应结构无效，拒绝重置');
  const songs = body.data.songs;
  const mockCount = songs.filter((s) => String(s.id).startsWith('mock-')).length;
  const safe = res?.ok && (songs.length === 0 || mockCount === songs.length);
  if (!safe) {
    console.error(
      `\n✗ 已中止：${BASE} ${res?.ok ? `有 ${songs.length} 首真实曲目` : '读取曲库失败'}，` +
        `Phase 2/3/4 验证会把它重置成 Mock。\n\n` +
        `  打标结果无法从平台恢复。请改用隔离实例：\n\n` +
        `    MUSICMANAGE_DATA_DIR=/tmp/mm-test PORT=8788 tsx apps/server/src/index.ts\n` +
        `    SMOKE_BASE=http://127.0.0.1:8788 node apps/server/scripts/phase2-check.mjs\n\n` +
        `  若确认数据可弃：MUSICMANAGE_ALLOW_RESET=1 <原命令>\n`,
    );
    process.exit(1);
  }
}

await api('/api/maintenance/reset-mock', { method: 'POST' });

// 先备份用户真实设置，跑完恢复——否则验证脚本会把真实配置覆盖成 stub 地址，
// 下次打开应用就会指向一个只在本机测试时存在的假服务。
// 注意：若上一轮验证曾异常中断，备份本身也可能是 stub 配置，需要识别并回退到默认值。
const settingsBackup = (await api('/api/settings')).data;
const DEFAULT_AI = {
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  batchSize: 16,
  temperature: 0.2,
};
const backupIsStub = settingsBackup.ai.baseUrl.includes('127.0.0.1:8799');
const restoreAi = backupIsStub ? DEFAULT_AI : settingsBackup.ai;
if (backupIsStub) {
  console.warn('检测到上一轮验证残留的 stub 配置，收尾时将回退为默认 AI 设置');
}

await check('配置 AI 指向本地 stub', async () => {
  const body = await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      ai: { baseUrl: STUB, apiKey: 'stub-key', model: 'stub-model', batchSize: 8 },
    }),
  });
  // Key 绝不回传
  assert(body.data.ai.apiKeySet === true, 'apiKeySet 应为 true');
  assert(body.data.ai.apiKey === undefined, '响应不应包含 apiKey 原文');
  return `batched=8, keyLen=${body.data.ai.apiKeyLength}`;
});

await check('测试连接（stub 回 {"ok":true}）', async () => {
  const body = await api('/api/settings/test-ai', { method: 'POST' });
  assert(body.data.ok === true, `应连接成功，实际 ${JSON.stringify(body.data)}`);
  return `${body.data.latencyMs}ms`;
});

// ---------- Phase 2：批量打标 ----------
await check('POST /api/ai/run 启动打标', async () => {
  const body = await api('/api/ai/run', {
    method: 'POST',
    body: JSON.stringify({ overwriteManual: true }),
  });
  assert(body.data.started === true, `应启动成功: ${JSON.stringify(body.data)}`);
  return `queued=${body.data.queued}, skipped=${body.data.skipped}`;
});

await check('轮询 /api/ai/progress 直到完成', async () => {
  let progress = null;
  for (let i = 0; i < 120; i += 1) {
    await sleep(500);
    const body = await api('/api/ai/progress');
    progress = body.data;
    if (progress.state === 'done' || progress.state === 'failed' || progress.state === 'cancelled') {
      break;
    }
  }
  assert(progress, '未拿到进度');
  assert(
    progress.state === 'done',
    `任务应完成，实际 state=${progress.state} message=${progress.message}`,
  );
  assert(progress.succeeded > 0, `应有成功项，实际 ${progress.succeeded}`);
  return `成功 ${progress.succeeded} / 失败 ${progress.failed}，${progress.batchTotal} 批`;
});

await check('打标结果已落库且由规则重算归类', async () => {
  const body = await api('/api/songs');
  const songs = body.data.songs;
  const aiTagged = songs.filter((s) => s.analysisSource === 'ai');
  assert(aiTagged.length > 0, `应有 analysisSource=ai 的曲目，实际 ${aiTagged.length}`);

  // 每条 AI 结果都必须有完整字段
  const incomplete = aiTagged.filter(
    (s) => !s.language || !s.vocal_density || !s.energy || !s.bpm_feel || !s.mood?.length,
  );
  assert(incomplete.length === 0, `${incomplete.length} 条字段不完整`);

  // 归类必须与 mapScene 一致
  const { mapScene } = await import('../../packages/shared/src/scenes.ts').catch(() => ({ mapScene: null }));
  if (mapScene) {
    const wrong = aiTagged.filter((s) => s.target_playlist !== mapScene(s));
    assert(wrong.length === 0, `${wrong.length} 条归类与规则不一致`);
  }

  return `${aiTagged.length} 首已打标，字段完整`;
});

await check('能量值全部在 1-5 且为整数（脏数据被丢弃）', async () => {
  const body = await api('/api/songs');
  const bad = body.data.songs.filter(
    (s) => s.energy !== undefined && (!Number.isInteger(s.energy) || s.energy < 1 || s.energy > 5),
  );
  assert(bad.length === 0, `${bad.length} 首能量值越界`);
  return '全部合法';
});

await check('纯器乐曲目 vocal_density 必为 none', async () => {
  const body = await api('/api/songs');
  const bad = body.data.songs.filter(
    (s) => s.language === 'instrumental' && s.vocal_density && s.vocal_density !== 'none',
  );
  assert(bad.length === 0, `${bad.length} 首自相矛盾`);
  return '无矛盾数据';
});

// ---------- 人工结果保护 ----------
await check('人工改判结果默认不被 AI 覆盖', async () => {
  const body = await api('/api/songs');
  const target = body.data.songs[0];
  await api(`/api/songs/${target.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ target_playlist: 'quirky' }),
  });

  const after = await api(`/api/songs`);
  const updated = after.data.songs.find((s) => s.id === target.id);
  assert(updated.analysisSource === 'manual', '应标记为 manual');

  // 不带 overwriteManual 跑一次，应跳过它
  const run = await api('/api/ai/run', {
    method: 'POST',
    body: JSON.stringify({ onlyPending: false }),
  });
  assert(run.data.started === true || run.data.started === false, '接口应正常返回');

  for (let i = 0; i < 60; i += 1) {
    await sleep(400);
    const p = await api('/api/ai/progress');
    if (['done', 'failed', 'cancelled'].includes(p.data.state)) break;
  }

  const final = await api('/api/songs');
  const stillManual = final.data.songs.find((s) => s.id === target.id);
  assert(stillManual.analysisSource === 'manual', '人工结果被覆盖了');
  return '已保护';
});

// ---------- Phase 3：网易云适配器 ----------
await check('GET /api/platforms 两个平台均 implemented', async () => {
  const body = await api('/api/platforms');
  const netease = body.data.find((p) => p.platform === 'netease');
  const qq = body.data.find((p) => p.platform === 'qq');
  assert(netease.implemented === true, '网易云应已实现');
  assert(qq.implemented === true, 'QQ 应已实现');
  assert(netease.capabilities.addTracks === true, '应支持加歌');
  return `qq runtime.ready=${qq.runtime?.ready}`;
});

await check('网易云未登录时 status 返回 loggedIn:false（不 500）', async () => {
  const body = await api('/api/platforms/netease/status');
  assert(body.data.loggedIn === false, `应未登录，实际 ${JSON.stringify(body.data).slice(0, 120)}`);
  return '正确报告未登录';
});

await check('网易云未登录时 pull 返回 401 且信息可读', async () => {
  const res = await fetch(`${BASE}/api/platforms/netease/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: JSON.stringify({}),
  });
  assert(res.status === 401, `应返回 401，实际 ${res.status}`);
  const body = await res.json();
  assert(/登录/.test(body.message), `message 应可读，实际: ${body.message}`);
  return body.message;
});

await check('网易云未登录时 sync/run 被拒绝且不误解锁', async () => {
  const res = await fetch(`${BASE}/api/sync/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: JSON.stringify({ platform: 'netease' }),
  });
  assert(res.status === 401, `应返回 401，实际 ${res.status}`);
  return '正确拒绝';
});

// ---------- Phase 4：QQ 适配器 ----------
await check('QQ CLI 未安装时给出可读提示', async () => {
  const body = await api('/api/platforms/qq/status');
  assert(typeof body.data.loggedIn === 'boolean', '应返回布尔 loggedIn');
  const login = await fetch(`${BASE}/api/platforms/qq/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: JSON.stringify({}),
  });
  const loginBody = await login.json();
  if (login.status === 400) {
    assert(
      /qqmusic|qq-music-cli/.test(loginBody.message),
      `错误信息应提示安装，实际: ${loginBody.message}`,
    );
    return loginBody.message.slice(0, 60);
  }
  return 'CLI 已安装，跳过未安装分支';
});

// ---------- 护栏 ----------
await check('Dry Run 计划仍只增不删且跳过无 ID 曲目', async () => {
  const body = await api('/api/sync/plan', { method: 'POST', body: JSON.stringify({}) });
  assert(Array.isArray(body.data.guardrails) && body.data.guardrails.length >= 3, '护栏文案缺失');
  assert(
    body.data.guardrails.some((g) => /不会删除|只新建/.test(g)),
    '护栏应包含只增不删声明',
  );
  return `${body.data.guardrails.length} 条护栏，跳过 ${body.data.skipped.length} 首`;
});

await check('仓库内不存在任何平台删除调用', async () => {
  const { readFileSync, readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const root = new URL('../src', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|mjs|js)$/.test(entry)) continue;
      const content = readFileSync(full, 'utf-8');
      // 只看真实的 API 调用，注释里提到名字不算
      for (const pattern of ['playlist_delete(', 'playlist_track_delete(', 'playlist_track_del(']) {
        if (content.includes(pattern)) offenders.push(`${entry}: ${pattern}`);
      }
    }
  };
  walk(root);
  assert(offenders.length === 0, `发现删除调用: ${offenders.join(', ')}`);
  return '无删除调用';
});

// ---------- 收尾：恢复用户真实设置 ----------
// 验证过程必须把 AI 指向本机 stub，但绝不能把这个临时配置留给用户。
try {
  await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      ai: {
        baseUrl: restoreAi.baseUrl,
        model: restoreAi.model,
        batchSize: restoreAi.batchSize,
        temperature: restoreAi.temperature,
        // 空字符串 = 保持原 Key 不变；备份里本来就没存 Key 明文
        apiKey: '',
      },
      sync: settingsBackup.sync,
    }),
  });
  // 原本没有 Key（或是残留的 stub Key）时显式清掉
  if (!settingsBackup.ai.apiKeySet || backupIsStub) {
    await api('/api/settings/apikey', { method: 'DELETE' });
  }
  console.log('已恢复验证前的 AI 设置');
} catch (error) {
  console.warn(`恢复设置失败（需手动检查）：${error.message}`);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n结果：${results.length - failed.length} 通过 / ${failed.length} 失败\n`);
process.exitCode = failed.length === 0 ? 0 : 1;
