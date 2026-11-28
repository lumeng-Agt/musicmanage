/**
 * Phase 2.5 UI 验证：联网复核按钮、进度条、证据面板。
 *
 * 前置：需要一个**隔离数据目录**的 server 实例（脚本会 reset-mock，
 * 绝不能指向用户真实曲库）。通过 API_BASE 指定，默认 8788。
 */
const CDP_PORT = Number(process.env.CDP_PORT ?? 9334);
const BASE = process.env.UI_BASE ?? 'http://localhost:5173/';
const API_BASE = process.env.API_BASE ?? 'http://127.0.0.1:8788/api';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function getWsUrl() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* 未就绪 */
    }
    await sleep(250);
  }
  throw new Error('找不到 CDP 页面');
}

const ws = new WebSocket(await getWsUrl());
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

let msgId = 0;
const pending = new Map();
const consoleErrors = [];
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(msg.params?.exceptionDetails?.exception?.description ?? 'unknown');
  }
});

const send = (method, params = {}) => {
  msgId += 1;
  const id = msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`CDP 超时: ${method}`));
      }
    }, 30000);
  });
};

const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? 'JS 异常');
  }
  return result.result.value;
};

await send('Page.enable');
await send('Runtime.enable');

// 重置为内置 mock——只允许对隔离实例执行（会把曲库清成 20 首 Mock）
if (process.env.MUSICMANAGE_ALLOW_RESET !== '1') {
  const res = await fetch(`${API_BASE}/songs`).catch(() => null);
  const body = res ? await res.json().catch(() => null) : null;
  if (!Array.isArray(body?.data?.songs)) throw new Error('曲库响应结构无效，拒绝重置');
  const songs = body.data.songs;
  const isMock = songs.length === 0 || songs.every((s) => String(s.id).startsWith('mock-'));
  if (!isMock) {
    console.error(
      `\n✗ 已中止：${API_BASE} 有 ${songs.length} 首真实曲目，本脚本会把它重置成 Mock。\n` +
        `  请改用隔离实例（见 README「验证」一节的隔离启动命令），\n` +
        `  或确认数据可弃后加 MUSICMANAGE_ALLOW_RESET=1。\n`,
    );
    process.exit(1);
  }
}
await fetch(`${API_BASE}/maintenance/reset-mock`, { method: 'POST' }).catch(() => {});

await send('Page.navigate', { url: `${BASE}?api=${encodeURIComponent(API_BASE)}` });
await sleep(3500);

console.log('\nPhase 2.5 UI 验证\n');

// ---- 1. 联网复核按钮存在 ----
const btn = await evaluate(`
  (() => {
    const all = [...document.querySelectorAll('button')];
    const target = all.find(b => /联网复核/.test(b.innerText));
    return target
      ? { found: true, text: target.innerText.replace(/\\s+/g,' ').trim(), disabled: target.disabled }
      : { found: false, allButtons: all.map(b=>b.innerText.trim()).filter(Boolean).slice(0,14) };
  })()
`);
record('看板存在「联网复核」按钮', btn.found, btn.found ? btn.text : JSON.stringify(btn.allButtons));

// ---- 2. 低置信度入口仍在（未被我改坏） ----
const lowBtn = await evaluate(`
  (() => {
    const t = [...document.querySelectorAll('button')].find(b => /低置信度/.test(b.innerText));
    return t ? t.innerText.replace(/\\s+/g,' ').trim() : null;
  })()
`);
record('原有「低置信度待人工复核」入口保留', !!lowBtn, lowBtn ?? '未找到');

// ---- 3. 点击复核，观察进度条 ----
if (btn.found && !btn.disabled) {
  await evaluate(`
    (() => {
      const b = [...document.querySelectorAll('button')].find(x => /联网复核/.test(x.innerText));
      b?.click();
    })()
  `);
  await sleep(2500);

  const running = await evaluate(`
    (() => {
      const text = document.body.innerText;
      return {
        hasFraction: /\\d+\\/\\d+/.test(text),
        hasProgressHint: /采集|复核|外部情报/.test(text),
      };
    })()
  `);
  record('点击后出现复核进度（分数或提示）', running.hasFraction || running.hasProgressHint, JSON.stringify(running));

  // 等任务结束
  for (let i = 0; i < 60; i += 1) {
    const p = await (await fetch(`${API_BASE}/review/progress`)).json().catch(() => null);
    if (p?.data && ['done', 'failed', 'cancelled'].includes(p.data.state)) break;
    await sleep(1000);
  }
  await sleep(1500);
}

// ---- 4. 打开一首低置信度曲目，检查「已复核」角标与证据 ----
// 注意：浏览器内必须走相对路径 /api（由 vite 代理转发），
// 直接 fetch 127.0.0.1:8788 会撞 CORS。
const detail = await evaluate(`
  (async () => {
    const res = await fetch('/api/songs');
    const json = await res.json();
    const songs = json.data?.songs ?? [];
    const reviewed = songs.find(s => s.webReviewed);
    return reviewed
      ? { id: reviewed.id, title: reviewed.title, evidence: !!reviewed.evidence }
      : { none: true, lowCount: songs.filter(s => s.confidence === 'low').length };
  })()
`);

record('存在已复核曲目', !!detail && !detail.none, detail?.none ? `无（低置信度 ${detail.lowCount} 首）` : detail?.title);
record('已复核曲目带证据快照', detail?.evidence === true);

// ---- 5. 打开详情面板看角标 ----
// 注意：曲目行是 role="row" 的 div，且**双击**才打开 Inspector（单击是选中）。
if (detail && !detail.none) {
  const opened = await evaluate(`
    (() => {
      const rows = [...document.querySelectorAll('[role="row"]')];
      // 先按标题匹配到那首已复核曲目
      const target = rows.find(r => r.innerText.includes(${JSON.stringify(detail.title)})) ?? rows[0];
      if (!target) return { ok: false, reason: 'no rows', rowCount: rows.length };
      target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      return { ok: true, rowCount: rows.length, text: target.innerText.slice(0, 40) };
    })()
  `);
  await sleep(1400);

  const inspector = await evaluate(`
    (() => {
      const aside = document.querySelector('aside[aria-label="曲目详情"]');
      if (!aside) return { found: false };
      const text = aside.innerText;
      return {
        found: true,
        hasBadge: text.includes('已复核'),
        hasEvidenceSection: /复核证据/.test(text),
        hasNetedseSource: /网易云/.test(text),
      };
    })()
  `);
  record('详情面板打开', inspector.found);
  record('显示「已复核」角标', inspector.hasBadge === true);
  record('显示「复核证据」区块', inspector.hasEvidenceSection === true, JSON.stringify(inspector));

  // ---- 6. 展开证据，确认能读到热评/歌词 ----
  await evaluate(`
    (() => {
      const aside = document.querySelector('aside[aria-label="曲目详情"]');
      const t = [...(aside?.querySelectorAll('button') ?? [])].find(b => /复核证据/.test(b.innerText));
      t?.click();
    })()
  `);
  await sleep(900);

  const expanded = await evaluate(`
    (() => {
      const aside = document.querySelector('aside[aria-label="曲目详情"]');
      const text = aside?.innerText ?? '';
      return {
        hasComments: /热评/.test(text),
        hasLyric: /歌词/.test(text),
        hasCount: /扫描/.test(text) || /保留/.test(text),
      };
    })()
  `);
  record('展开后可见热评/歌词证据', expanded.hasComments && expanded.hasLyric, JSON.stringify(expanded));
}

// ---- 7. 设置页含新配置项 ----
await evaluate(`
  (() => {
    const nav = [...document.querySelectorAll('button,a')].find(x => /设置/.test(x.innerText));
    nav?.click();
  })()
`);
await sleep(1200);

const settings = await evaluate(`
  (() => {
    const text = document.body.innerText;
    const hasLastfm = /Last\\.fm/i.test(text);
    const hasSearchProvider = /Tavily|Serper|联网搜索服务商/.test(text);
    // 超时字段只在选了搜索服务商后才渲染，先切到 Tavily
    const select = [...document.querySelectorAll('select')].find(s => /tavily/i.test(s.innerHTML));
    let hasTimeoutAfterSwitch = /超时/.test(text);
    if (select) {
      select.value = 'tavily';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { hasLastfm, hasSearchProvider, hasTimeoutBefore: hasTimeoutAfterSwitch, hasSelect: !!select };
  })()
`);
await sleep(800);
const afterSwitch = await evaluate(`
  (() => {
    const text = document.body.innerText;
    return { hasTimeout: /超时/.test(text), hasApiKeyField: /Tavily.*API Key|API Key/i.test(text) };
  })()
`);
record('设置页含 Last.fm 配置', settings.hasLastfm);
record('设置页含搜索服务商配置', settings.hasSearchProvider);
record('选择搜索服务商后出现超时与 Key 配置', afterSwitch.hasTimeout, JSON.stringify(afterSwitch));

// ---- 8. 无 JS 运行时异常 ----
record('无未捕获的前端异常', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok).length;
console.log(`\n结果: ${results.length - failed}/${results.length} 通过`);
process.exitCode = failed === 0 ? 0 : 1;
