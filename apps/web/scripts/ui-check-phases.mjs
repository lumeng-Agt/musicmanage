/**
 * Phase 2/3/4 的 UI 交互验证。
 *
 * 与 phase1 的 ui-check 不同，这里验证的是新功能：
 * AI 解析按钮与 SSE 进度、平台页登录态、SyncDialog 的解锁逻辑、
 * 以及「未登录时必须挡住同步」这条护栏。
 */
const CDP_PORT = Number(process.env.CDP_PORT ?? 9334);
const BASE = process.env.UI_BASE ?? 'http://localhost:5173/';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWsUrl() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* 还没起来 */
    }
    await sleep(250);
  }
  throw new Error('找不到 CDP 页面');
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        this.consoleErrors.push(
          msg.params?.exceptionDetails?.exception?.description ?? 'unknown exception',
        );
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
      }, 25000);
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'JS 异常');
    }
    return result.result.value;
  }

  async shot(path) {
    const result = await this.send('Page.captureScreenshot', {});
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path, Buffer.from(result.data, 'base64'));
  }
}

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const ws = new WebSocket(await getWsUrl());
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
const cdp = new Cdp(ws);
await cdp.send('Page.enable');
await cdp.send('Runtime.enable');

const API_BASE = process.env.API_BASE ?? 'http://127.0.0.1:8787/api';
// 先重置为内置 Mock，避免上一轮导入/打标留下的数据影响断言
await fetch(`${API_BASE}/maintenance/reset-mock`, { method: 'POST' }).catch(() => {});

await cdp.send('Page.navigate', { url: BASE });
await sleep(3500);

console.log('\nPhase 2/3/4 UI 验证\n');

// ---- 1. AI 解析按钮已启用 ----
const aiButton = await cdp.eval(`
  (() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'AI 解析');
    return btn ? { found: true, disabled: btn.disabled } : { found: false };
  })()
`);
record('顶栏「AI 解析」按钮已启用（不再是 Phase 1 的禁用态）', aiButton.found && !aiButton.disabled, JSON.stringify(aiButton));

// ---- 2. 点击 AI 解析，观察进度或提示 ----
await cdp.eval(`
  (() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'AI 解析');
    btn?.click();
  })()
`);
await sleep(2500);

const aiReaction = await cdp.eval(`
  (() => {
    const text = document.body.innerText;
    return {
      hasProgress: /AI \\d+\\/\\d+/.test(text),
      hasToast: /开始解析|无法开始|请先配置/.test(text),
      toastText: (text.match(/(开始解析|无法开始 AI 解析|请先[^\\n]*)/) ?? [''])[0],
    };
  })()
`);
record(
  '点击后给出真实反馈（开始解析或明确报错）',
  aiReaction.hasProgress || aiReaction.hasToast,
  aiReaction.toastText,
);

// 等待打标完成（stub 很快）
for (let i = 0; i < 60; i += 1) {
  await sleep(500);
  const done = await cdp.eval(`!/AI \\d+\\/\\d+/.test(document.body.innerText)`);
  if (done) break;
}

const aiDone = await cdp.eval(`
  (() => {
    const text = document.body.innerText;
    return { finished: !/AI \\d+\\/\\d+/.test(text), sample: text.slice(0, 120) };
  })()
`);
record('打标任务结束且进度条消失', aiDone.finished);

await cdp.shot('docs/shot-p2-ai.png');

// ---- 3. 平台页：两个平台均已接通 ----
await cdp.eval(`
  (() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.innerText.trim().startsWith('平台账号'));
    btn?.click();
  })()
`);
await sleep(1500);

const platformState = await cdp.eval(`
  (() => {
    const text = document.querySelector('main')?.innerText ?? '';
    return {
      neteaseImplemented: !text.includes('Phase 3 待接通'),
      qqImplemented: !text.includes('Phase 4 待接通'),
      hasLogin: text.includes('扫码登录') || text.includes('CLI 授权'),
      hasPull: text.includes('拉取歌单'),
      cliMissing: text.includes('CLI 未安装') || text.includes('未检测到 qqmusic'),
      allDone: (text.match(/Phase [1-4]/g) ?? []).length,
    };
  })()
`);
record('平台页显示两个适配器均已接通', platformState.neteaseImplemented && platformState.qqImplemented);
record('页面提供登录与拉取入口', platformState.hasLogin && platformState.hasPull);
record('QQ CLI 缺失状态被如实展示', platformState.cliMissing, '未安装 CLI 时显示不可用');

await cdp.shot('docs/shot-p2-platforms.png');

// ---- 4. SyncDialog：未登录必须挡住执行 ----
await cdp.eval(`
  (() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '同步到平台');
    btn?.click();
  })()
`);
await sleep(2000);

const syncState = await cdp.eval(`
  (() => {
    const dialog = document.querySelector('dialog');
    if (!dialog) return { open: false };
    const text = dialog.innerText;
    const execBtn = [...dialog.querySelectorAll('button')].find(b => b.innerText.includes('执行同步'));
    return {
      open: true,
      hasDryRun: text.includes('Dry Run') || text.includes('同步执行计划'),
      hasGuardrails: text.includes('不会删除') || text.includes('只包含'),
      execDisabled: execBtn ? execBtn.disabled : null,
      mentionsLogin: /还没有已登录的平台账号|请先在/.test(text),
    };
  })()
`);
record('Dry Run 弹窗打开', syncState.open === true);
record('展示护栏条款', syncState.hasGuardrails === true);
record(
  '未登录时「执行同步」被禁用且说明原因',
  syncState.execDisabled === true && syncState.mentionsLogin === true,
  `disabled=${syncState.execDisabled}, 有提示=${syncState.mentionsLogin}`,
);

// 勾选确认后依然应禁用（因为未登录）
await cdp.eval(`
  (() => {
    const dialog = document.querySelector('dialog');
    const cb = dialog?.querySelector('input[type="checkbox"]');
    if (cb) { cb.click(); }
  })()
`);
await sleep(600);
const stillDisabled = await cdp.eval(`
  (() => {
    const dialog = document.querySelector('dialog');
    const execBtn = [...(dialog?.querySelectorAll('button') ?? [])].find(b => b.innerText.includes('执行同步'));
    return execBtn ? execBtn.disabled : null;
  })()
`);
record('勾选确认后仍未解锁（未登录）', stillDisabled === true, `disabled=${stillDisabled}`);

await cdp.shot('docs/shot-p2-sync.png');
await cdp.eval(`document.querySelector('dialog')?.close()`);
await sleep(500);

// ---- 5. 设置页：API Key 不回显 ----
await cdp.eval(`
  (() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '设置');
    btn?.click();
  })()
`);
await sleep(1200);
const keySafety = await cdp.eval(`
  (() => {
    const text = document.body.innerText;
    const input = document.querySelector('input[type="password"]');
    return {
      noKeyInText: !/stub-key/.test(text),
      keyInputEmpty: input ? input.value === '' : null,
      keyConfigured: /已配置|未配置/.test(text),
    };
  })()
`);
record('设置页不泄露 API Key 明文', keySafety.noKeyInText === true);
record('Key 输入框不回填', keySafety.keyInputEmpty === true);
record('展示 Key 配置状态', keySafety.keyConfigured === true);

// ---- 6. 无 JS 异常 ----
record('无未捕获 JS 异常', cdp.consoleErrors.length === 0, cdp.consoleErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\nUI 结果：${results.length - failed.length} 通过 / ${failed.length} 失败\n`);
ws.close();
process.exitCode = failed.length === 0 ? 0 : 1;
