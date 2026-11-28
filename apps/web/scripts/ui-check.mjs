/**
 * 交互验证脚本：用 Chrome DevTools Protocol 驱动无头浏览器，
 * 走一遍 Phase 1 的关键交互路径并截图。
 *
 * 用法（需要先在 9333 端口启动带 --remote-debugging-port 的 Chrome）：
 *   node scripts/ui-check.mjs
 */
const CDP_PORT = process.env.CDP_PORT ?? 9333;
const BASE = process.env.UI_BASE ?? 'http://localhost:5173/';
const API_BASE = process.env.API_BASE ?? 'http://127.0.0.1:8787/api';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWsUrl() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* 浏览器还没起来 */
    }
    await sleep(250);
  }
  throw new Error('找不到可用的 CDP 页面');
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    this.id += 1;
    const id = this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`${method} 超时`));
        }
      }, 20000);
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'JS 执行异常');
    }
    return result.result.value;
  }
}

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const wsUrl = await getWsUrl();
const ws = new WebSocket(wsUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
const cdp = new Cdp(ws);
await cdp.send('Page.enable');
await cdp.send('Runtime.enable');

// 先重置为内置 Mock，保证断言不受上一轮导入/打标留下的数据影响。
// 但绝不能对着真实曲库 reset——先过保护闸门。
const guard = await (async () => {
  if (process.env.MUSICMANAGE_ALLOW_RESET === '1') return { allowed: true };
  try {
    const res = await fetch(`${API_BASE}/songs`);
    const body = await res.json();
    if (!Array.isArray(body?.data?.songs)) throw new Error('曲库响应结构无效，拒绝重置');
  const songs = body.data.songs;
    const isMock = songs.length === 0 || songs.every((s) => String(s.id).startsWith('mock-'));
    return { allowed: isMock, count: songs.length };
  } catch {
    return { allowed: false, count: 0 };
  }
})();

if (!guard.allowed) {
  console.error(
    `\n✗ 已中止：当前后端有 ${guard.count} 首真实曲目，UI 验证会把它重置成 Mock。\n` +
      `  打标结果无法从平台恢复。请改用隔离实例：\n\n` +
      `    MUSICMANAGE_DATA_DIR=/tmp/mm-test PORT=8788 tsx apps/server/src/index.ts\n` +
      `    MUSICMANAGE_API_TARGET=http://127.0.0.1:8788 vite --port 5174\n` +
      `    API_BASE=http://127.0.0.1:8788/api UI_BASE=http://localhost:5174/ node apps/web/scripts/ui-check.mjs\n\n` +
      `  若确认数据可弃：MUSICMANAGE_ALLOW_RESET=1 <原命令>\n`,
  );
  process.exit(1);
}

await fetch(`${API_BASE}/maintenance/reset-mock`, { method: 'POST' }).catch(() => {});

await cdp.send('Page.navigate', { url: BASE });
await sleep(3500);

// ---- 1. 首屏数据 ----
const total = await cdp.eval(`document.body.innerText.match(/(\\d+)\\s*首待整理曲目/)?.[1] ?? null`);
record('首屏加载 20 首 Mock', total === '20', `实际 ${total}`);

const cardCount = await cdp.eval(`
  [...document.querySelectorAll('button')].filter(b => /专注|深夜|日常|高能|奇趣/.test(b.innerText)).length
`);
record('五张场景卡渲染', cardCount >= 5, `匹配 ${cardCount} 个块`);

// ---- 2. 搜索筛选 ----
await cdp.eval(`
  (() => {
    const input = document.querySelector('input[placeholder*="搜索歌名"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Numb');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()
`);
await sleep(700);
const searchRows = await cdp.eval(`
  [...document.querySelectorAll('[role="row"]')].filter(r => r.innerText.includes('Numb')).length
`);
record('搜索过滤生效', searchRows >= 1, `命中 ${searchRows} 行`);

await cdp.eval(`
  (() => {
    const input = document.querySelector('input[placeholder*="搜索歌名"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()
`);
await sleep(500);

// ---- 3. 仅看低置信度 ----
await cdp.eval(`
  [...document.querySelectorAll('button')].find(b => b.innerText.includes('仅看低置信度'))?.click()
`);
await sleep(700);
const lowRows = await cdp.eval(`document.querySelectorAll('[role="row"][tabindex="0"]').length`);
record('低置信度筛选（应为 3 首）', lowRows === 3, `实际 ${lowRows} 行`);

await cdp.eval(`
  [...document.querySelectorAll('button')].find(b => b.innerText.includes('仅看低置信度'))?.click()
`);
await sleep(500);

// ---- 4. 打开详情面板 ----
await cdp.eval(`
  (() => {
    const row = document.querySelector('[role="row"][tabindex="0"]');
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  })()
`);
await sleep(800);
const inspectorOpen = await cdp.eval(`Boolean(document.querySelector('aside[aria-label="曲目详情"]'))`);
record('双击打开详情面板', inspectorOpen === true);

// ---- 5. 通过详情面板改能量并应用 ----
const applied = await cdp.eval(`
  (() => {
    const detail = document.querySelector('aside[aria-label="曲目详情"]');
    if (!detail) return 'no-inspector';
    const btn = [...detail.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '能量 5');
    if (!btn) return 'no-energy';
    btn.click();
    return 'clicked';
  })()
`);
await sleep(400);
const recompute = await cdp.eval(`
  (() => {
    const detail = document.querySelector('aside[aria-label="曲目详情"]');
    const btn = [...detail.querySelectorAll('button')].find(b => b.innerText.includes('应用并重算'));
    if (!btn) return 'no-apply';
    btn.click();
    return 'applied';
  })()
`);
await sleep(1500);
record('详情面板改能量并重算', applied === 'clicked' && recompute === 'applied', `${applied}/${recompute}`);

// 校验确定性映射的优先级：该曲已标记实验性，即使能量改到 5，
// 按「优先级 1：实验性 -> quirky」也必须留在 quirky，而不是被能量抢走。
const priorityOneWins = await cdp.eval(`
  (() => {
    const detail = document.querySelector('aside[aria-label="曲目详情"]');
    if (!detail) return { ok: false, reason: 'no-inspector' };
    const text = detail.innerText;
    return {
      ok: text.includes('奇趣') && text.includes('优先级 1'),
      hasQuriky: text.includes('奇趣'),
      hasPriority1: text.includes('优先级 1'),
    };
  })()
`);
record(
  '优先级 1（实验性）压过能量 5，仍留在 quirky',
  priorityOneWins.ok === true,
  JSON.stringify(priorityOneWins),
);

// 关闭详情面板
await cdp.eval(`
  [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '关闭详情')?.click()
`);
await sleep(400);

// ---- 6. Dry Run 弹窗 ----
await cdp.eval(`
  [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '同步到平台')?.click()
`);
await sleep(1600);
const dialogText = await cdp.eval(`
  (() => {
    const d = document.querySelector('dialog');
    return d ? d.innerText : '';
  })()
`);
record(
  'Dry Run 弹窗显示计划',
  dialogText.includes('Dry Run') && dialogText.includes('只新建歌单并添加曲目'),
  dialogText ? `${dialogText.length} 字符` : '未出现',
);
record(
  'Dry Run 执行按钮被禁用（未登录任何平台）',
  await cdp.eval(`
    (() => {
      const d = document.querySelector('dialog');
      if (!d) return false;
      const btn = [...d.querySelectorAll('button')].find(b => b.innerText.includes('执行同步'));
      return btn ? btn.disabled : false;
    })()
  `) === true,
);

const skipReasons = await cdp.eval(`
  (() => {
    const d = document.querySelector('dialog');
    return d ? (d.innerText.match(/缺少平台歌曲 ID/g) ?? []).length : 0;
  })()
`);
record('Dry Run 明确列出跳过原因', skipReasons >= 1, `${skipReasons} 次`);

await cdp.send('Page.captureScreenshot', {}).then(async (r) => {
  const fs = await import('node:fs/promises');
  await fs.writeFile('docs/shot-sync.png', Buffer.from(r.data, 'base64'));
});

await cdp.eval(`document.querySelector('dialog')?.close()`);
await sleep(400);

// ---- 7. 切换到导入页并导入 ----
await cdp.eval(`
  (() => {
    const btn = [...document.querySelectorAll('button')]
      .find(b => b.innerText.trim().startsWith('导入 / 导出'));
    btn?.click();
  })()
`);
await sleep(800);
const importView = await cdp.eval(`document.body.innerText.includes('粘贴歌单内容')`);
record('切换到导入页', importView === true);

await cdp.eval(`
  [...document.querySelectorAll('button')].find(b => b.innerText.includes('纯文本 示例'))?.click()
`);
await sleep(400);
await cdp.eval(`
  [...document.querySelectorAll('button')].find(b => b.innerText.includes('导入到曲库'))?.click()
`);
await sleep(1800);
const importResult = await cdp.eval(`
  (() => {
    const text = document.body.innerText;
    const m = text.match(/导入完成：新增 (\\d+) 首/);
    return m ? m[1] : null;
  })()
`);
record('文本导入成功', importResult !== null, `新增 ${importResult} 首`);

await cdp.send('Page.captureScreenshot', {}).then(async (r) => {
  const fs = await import('node:fs/promises');
  await fs.writeFile('docs/shot-import.png', Buffer.from(r.data, 'base64'));
});

// ---- 8. 平台页与设置页 ----
await cdp.eval(`
  (() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.innerText.trim().startsWith('平台账号'));
    btn?.click();
  })()
`);
await sleep(900);
const platformView = await cdp.eval(`
  (() => {
    const text = document.querySelector('main')?.innerText ?? '';
    return {
      redline: text.includes('接入红线'),
      // Phase 3/4 已交付：不再有「待接通」，而是真实登录/拉取入口
      hasLogin: text.includes('扫码登录') || text.includes('CLI 授权') || text.includes('CLI 未安装'),
      hasPull: text.includes('拉取歌单'),
      roadmap: text.includes('接入路线图'),
    };
  })()
`);
record(
  '平台页展示红线、登录入口与路线图',
  platformView.redline && platformView.hasLogin && platformView.hasPull && platformView.roadmap,
  JSON.stringify(platformView),
);
await cdp.send('Page.captureScreenshot', {}).then(async (r) => {
  const fs = await import('node:fs/promises');
  await fs.writeFile('docs/shot-platforms.png', Buffer.from(r.data, 'base64'));
});

await cdp.eval(`
  (() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '设置');
    btn?.click();
  })()
`);
await sleep(800);
const settingsView = await cdp.eval(`
  (() => {
    const text = document.querySelector('main')?.innerText ?? '';
    return text.includes('AI 接口') && text.includes('同步护栏') && text.includes('本地数据');
  })()
`);
record('设置页渲染', settingsView === true);

const keyHidden = await cdp.eval(`
  (() => {
    const text = document.body.innerText;
    return !/sk-[A-Za-z0-9]{8,}/.test(text);
  })()
`);
record('页面未泄露 API Key', keyHidden === true);

// ---- 9. 控制台错误检查 ----
const consoleErrors = await cdp.eval(`window.__uiErrors ? window.__uiErrors.length : 0`);
record('无 JS 运行时错误', consoleErrors === 0, `捕获 ${consoleErrors} 个`);

await cdp.send('Page.captureScreenshot', {}).then(async (r) => {
  const fs = await import('node:fs/promises');
  await fs.writeFile('docs/shot-settings.png', Buffer.from(r.data, 'base64'));
});

const failed = results.filter((r) => !r.ok);
console.log(`\nUI 检查：${results.length - failed.length} 通过 / ${failed.length} 失败\n`);
ws.close();
process.exitCode = failed.length === 0 ? 0 : 1;
