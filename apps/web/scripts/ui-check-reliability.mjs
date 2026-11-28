/** Self-contained UI regression: isolated backend, frontend, fake AI and headless Chrome. */
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as tcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const temp = await mkdtemp(join(tmpdir(), 'songline-ui-'));
const output = join(root, 'docs/reliability');
await mkdir(output, { recursive: true });
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const port = async () => {
  const server = tcpServer(); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const n = server.address().port; await new Promise((r) => server.close(r)); return n;
};
const apiPort = await port(), webPort = await port(), cdpPort = await port();
const processes = [];
const logs = [];
function start(command, args, cwd, env = {}) {
  const child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  child.stdout.on('data', (s) => logs.push(s.toString())); child.stderr.on('data', (s) => logs.push(s.toString()));
  processes.push(child); return child;
}
async function stop(child) { if (child.exitCode !== null || child.signalCode !== null) return; const exited = new Promise((r) => child.once('exit', r)); child.kill(); await exited; }
const until = async (check, title) => {
  for (let n = 0; n < 150; n++) { try { if (await check()) return; } catch {} await delay(100); }
  throw new Error(`等待超时：${title}`);
};
const base = `http://127.0.0.1:${apiPort}/api`;
const request = async (path, method = 'GET', body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json(); if (!res.ok) throw new Error(data.message); return data.data ?? data;
};
const dataDir = join(temp, 'data');
const serverEnv = { PORT: String(apiPort), MUSICMANAGE_DATA_DIR: dataDir, LOG_LEVEL: 'error', CORS_ORIGINS: `http://127.0.0.1:${webPort}`, QQMUSIC_BIN: join(temp, 'no-qq-cli') };
let ws;
let fakeCalls = 0;
const fakeAi = createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw); fakeCalls++;
  const message = body.messages.at(-1).content;
  const ids = [...message.matchAll(/^\d+\.\s+id=([^ |]+)/gm)].map((m) => m[1]);
  const results = ids.map((id) => ({ id, language: 'zh', vocal_density: 'medium', energy: 3, bpm_feel: 'mid', mood: ['轻快', '温和'], sub_genre: '测试流行', is_experimental: false, confidence: 'medium', reason: '隔离测试结果' }));
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results }) } }], usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 } }));
});
await new Promise((r) => fakeAi.listen(0, '127.0.0.1', r));
let checks = 0;
const checked = (name) => { checks++; console.log(`✓ ${name}`); };
try {
  let server = start(process.execPath, ['--import', 'tsx', 'src/index.ts'], join(root, 'apps/server'), serverEnv);
  start(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(webPort)], join(root, 'apps/web'), { MUSICMANAGE_API_TARGET: `http://127.0.0.1:${apiPort}` });
  await until(async () => (await fetch(`${base}/health`)).ok, '后端就绪');
  await until(async () => (await fetch(`http://127.0.0.1:${webPort}`)).ok, '前端就绪');
  const chrome = process.env.CHROME_BIN ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  start(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-gpu', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${join(temp, 'chrome')}`, 'about:blank'], root);
  let tabs;
  await until(async () => { tabs = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json(); return tabs.some((t) => t.type === 'page'); }, '浏览器就绪');
  ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const waiting = new Map(); const errors = []; let intercept = null;
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq; const timer = setTimeout(() => { waiting.delete(id); reject(new Error(method)); }, 15000);
    waiting.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
  });
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    const pending = waiting.get(msg.id);
    if (pending) { waiting.delete(msg.id); clearTimeout(pending.timer); msg.error ? pending.reject(msg.error) : pending.resolve(msg.result); }
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description);
    if (msg.method === 'Page.javascriptDialogOpening') void send('Page.handleJavaScriptDialog', { accept: true });
    if (msg.method === 'Fetch.requestPaused' && intercept) void intercept(msg.params).catch((e) => errors.push(String(e)));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value;
  };
  const click = async (text) => {
    await until(() => evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})?.disabled === false`), `按钮可用：${text}`);
    return evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)}); b.click(); })()`);
  };
  const reload = async () => {
    const origin = await evaluate('performance.timeOrigin');
    await send('Page.reload');
    await until(() => evaluate(`performance.timeOrigin !== ${origin} && document.readyState === 'complete'`), '页面重载完成');
  };
  const screenshot = async (name) => { const { data } = await send('Page.captureScreenshot', { format: 'png' }); await writeFile(join(output, name), Buffer.from(data, 'base64')); };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${webPort}` });
  await until(() => evaluate(`document.body.innerText.includes('场景分析') && !document.body.innerText.includes('正在加载本地曲库')`), '场景分析');
  assert.equal(await evaluate(`document.querySelector('header h1').textContent`), '我的歌单');
  await click('场景分析');
  checked('默认进入我的歌单，场景分析作为独立辅助页面');
  const rows = (await request('/songs')).songs;
  const lows = rows.filter((s) => s.confidence === 'low');
  await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('人工复核')); b.click(); })()`);
  await until(() => evaluate(`!!document.querySelector('aside[aria-label="曲目详情"]')`), '复核详情');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '4', code: 'Digit4' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '4', code: 'Digit4' });
  await until(async () => (await request('/songs')).songs.find((s) => s.id === lows[0].id).humanReviewed, '快捷键改判');
  const changed = (await request('/songs')).songs.find((s) => s.id === lows[0].id);
  assert.equal(changed.target_playlist, 'hype'); assert.equal(changed.confidence, 'low'); assert.equal(changed.assignmentLocked, true);
  await until(() => evaluate(`document.querySelector('aside[aria-label="曲目详情"]').innerText.includes(${JSON.stringify(lows[1].title)})`), '自动下一首');
  checked('快捷键归类、锁定、保留模型置信度并自动下一首');
  await evaluate(`(() => { const label = [...document.querySelectorAll('label')].find((l) => l.textContent.includes('个人标签')); label.querySelector('input').focus(); })()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '4', code: 'Digit4', text: '4' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '4', code: 'Digit4' });
  assert.equal((await request('/songs')).songs.find((s) => s.id === lows[1].id).humanReviewed ?? false, false);
  checked('输入框中按数字不会触发改判');
  await evaluate(`(() => { const el = [...document.querySelectorAll('label')].find((l) => l.textContent.includes('个人标签')).querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'通勤，雨天'); el.dispatchEvent(new Event('input', { bubbles:true })); })()`);
  await click('保存个人标签');
  await until(async () => (await request('/songs')).songs.find((s) => s.id === lows[1].id).personalTags?.includes('通勤'), '标签保存');
  await click('撤销 Ctrl+Z');
  await until(async () => !(await request('/songs')).songs.find((s) => s.id === lows[1].id).personalTags?.length, '撤销');
  checked('个人标签保存与撤销');
  await click('任务 / 备份 / 评测');
  await until(() => evaluate(`document.body.innerText.includes('听感评测集')`), '工具页');
  await click('保存当前快照');
  await until(() => evaluate(`document.body.innerText.includes('快照已保存')`), '快照保存');
  checked('快照保存与列表展示');
  await click('准备 / 补充评测集');
  await until(() => evaluate(`!!document.querySelector('.max-h-80 input[type="checkbox"]')`), '评测采样');
  await evaluate(`document.querySelectorAll('.max-h-80 input[type="checkbox"]')[2].click()`);
  await until(async () => (await request('/evaluation')).dataset.some((i) => i.expected.includes('daily')), '人工评测标签');
  checked('评测抽样和人工标注，不自动伪造答案');
  const evaluatedId = (await request('/evaluation')).dataset.find((i) => i.expected.length).song.id;
  await request('/settings', 'PUT', { ai: { baseUrl: `http://127.0.0.1:${fakeAi.address().port}/v1`, apiKey: 'isolated-test-only', model: 'local-fake' } });
  await click('用当前模型评测（调用 API）');
  await until(async () => (await request('/jobs')).some((j) => j.kind === 'evaluation' && j.state === 'done'), '模型评测');
  const evaluated = await request('/evaluation'); const run = evaluated.runs.at(-1);
  assert.equal(run.metrics.accuracy, 1); assert.equal(run.tokens, 140); assert.equal(run.requests, 1); assert.equal(fakeCalls, 1);
  assert.equal((await request('/songs')).songs.find((s) => s.id === evaluatedId).target_playlist, rows.find((s) => s.id === evaluatedId).id === lows[0].id ? 'hype' : rows.find((s) => s.id === evaluatedId).target_playlist);
  await until(() => evaluate(`document.body.innerText.includes('命中率 100.0%')`), '评测报告');
  checked('本地假模型评测、真实用量统计、结果与曲库隔离');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await screenshot('tools.png');

  // Exercise the sync UI with intercepted fake-platform responses; engine behavior is covered by server tests.
  let syncCalls = 0; let pendingStream;
  const syncProgress = (state) => ({ state, platform: 'netease', playlistTotal: 1, playlistDone: state === 'done' ? 1 : 0,
    trackTotal: 1, trackAdded: state === 'done' ? 1 : 0, trackFailed: 0, currentBatch: 1, batchTotal: 1,
    playlists: [{ scene: 'focus', playlistName: '隔离测试 · 专注', platformPlaylistId: 'fake-target', created: false, totalTracks: 1, addedTracks: state === 'done' ? 1 : 0, failedTracks: 0, state: state === 'done' ? 'done' : 'writing', message: '隔离测试' }],
    message: state === 'done' ? '隔离同步完成' : '隔离同步进行中', startedAt: new Date().toISOString(), finishedAt: null, errors: [] });
  const fulfill = (requestId, data, contentType = 'application/json') => send('Fetch.fulfillRequest', { requestId, responseCode: 200,
    responseHeaders: [{ name: 'Content-Type', value: contentType }], body: Buffer.from(typeof data === 'string' ? data : JSON.stringify({ ok: true, data })).toString('base64') });
  intercept = async ({ requestId, request: req }) => {
    const path = new URL(req.url).pathname;
    if (path.endsWith('/status')) return fulfill(requestId, { loggedIn: true, implemented: true, platform: 'netease', nickname: '隔离假账号' });
    if (path.endsWith('/progress')) return fulfill(requestId, syncProgress(syncCalls ? 'done' : 'idle'));
    if (path.endsWith('/stream')) { pendingStream = requestId; return; }
    if (path.endsWith('/plan')) {
      const chosen = JSON.parse(req.postData ?? '{}').choices?.focus;
      return fulfill(requestId, { planId: `fake-plan-${chosen ?? 'new'}`, platform: 'netease', accountId: 'ui-fake-account', expiresAt: new Date(Date.now() + 600000).toISOString(), totalTracks: 1,
        willCreate: [{ playlist: 'focus', playlistName: '隔离测试 · 专注', action: chosen ? 'append' : 'create', platformPlaylistId: chosen || undefined, existingTracks: chosen ? 1 : 0,
          candidatePlaylists: [{ id: 'fake-target', name: '隔离测试 · 专注' }], tracks: [{ id: 'ui-track', title: '隔离测试曲目', artist: '假平台', platformTrackId: 'fake-track' }] }],
        skipped: chosen ? [{ id: 'already', title: '已存在的测试曲目', artist: '假平台', reason: '目标歌单已包含' }] : [], guardrails: ['隔离测试，无真实平台写入'] });
    }
    if (path.endsWith('/run')) {
      const body = JSON.parse(req.postData); assert.equal(body.confirmed, true); assert.equal(body.planId, 'fake-plan-fake-target'); syncCalls++;
      await fulfill(requestId, { started: true });
      if (pendingStream) await fulfill(pendingStream, `data: ${JSON.stringify(syncProgress('running'))}\n\ndata: ${JSON.stringify(syncProgress('done'))}\n\n`, 'text/event-stream');
      return;
    }
    await send('Fetch.continueRequest', { requestId });
  };
  await send('Fetch.enable', { patterns: [{ urlPattern: '*://*/api/platforms/netease/status' }, { urlPattern: '*://*/api/sync/*' }] });
  await reload();
  await until(() => evaluate(`document.body.innerText.includes('场景分析') && !document.body.innerText.includes('正在加载本地曲库')`), '同步 UI 准备');
  await click('场景分析');
  await click('同步到平台');
  await until(() => evaluate(`document.querySelector('dialog')?.innerText.includes('ui-fake-account')`), '绑定账号的同步预览');
  assert.equal(await evaluate(`[...document.querySelectorAll('dialog button')].find((b) => b.textContent.trim() === '执行同步').disabled`), true);
  await evaluate(`(() => { const el = document.querySelector('dialog select[aria-label="目标歌单"]'); el.value = 'fake-target'; el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await until(() => evaluate(`document.querySelector('dialog')?.innerText.includes('已存在 1 首已跳过')`), '追加计划重算');
  checked('同步预览绑定账号、选择目标后更新追加数量和重复跳过数');
  await screenshot('sync-plan.png');
  await evaluate(`document.querySelector('dialog input[type="checkbox"]').click()`);
  await click('执行同步');
  await until(() => evaluate(`document.querySelector('dialog')?.innerText.includes('隔离同步完成')`), '已确认的同步计划执行');
  assert.equal(syncCalls, 1);
  checked('同步执行必须确认具体计划，SSE 正确显示完成');
  await evaluate(`document.querySelector('dialog button[aria-label="关闭"]').click()`);
  await send('Fetch.disable'); intercept = null;

  // Preview controls use a stubbed media element: no external download or audible playback.
  intercept = async ({ requestId }) => fulfill(requestId, { url: 'https://audio-ssl.itunes.apple.com/test.m4a', seconds: 30, source: '隔离预览' });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*://*/api/songs/*/preview' }] });
  await click('曲库');
  await until(() => evaluate(`!!document.querySelector('[data-virtual-count] [role="row"]')`), '曲库行');
  await evaluate(`document.querySelector('[data-virtual-count] [role="row"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
  await click('加载试听（最多 30 秒）');
  await until(() => evaluate(`!!document.querySelector('audio')`), '内嵌播放器');
  await evaluate(`(() => { const a=document.querySelector('audio'); window.previewPlays=0; window.previewPauses=0; let paused=true; Object.defineProperty(a,'paused',{get:()=>paused}); a.play=async()=>{paused=false;window.previewPlays++}; a.pause=()=>{paused=true;window.previewPauses++}; document.activeElement.blur(); })()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space' });
  assert.equal(await evaluate('window.previewPlays'), 1);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space' });
  assert.equal(await evaluate('window.previewPauses'), 1);
  await evaluate(`document.querySelector('aside input').focus()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space' });
  assert.equal(await evaluate('window.previewPlays'), 1);
  checked('内嵌试听 Space 播放暂停，编辑输入时不误触');
  await send('Fetch.disable'); intercept = null;

  await request('/import', 'POST', { format: 'json', content: JSON.stringify(Array.from({length:5000}, (_,i)=>({title:`Virtual ${String(i).padStart(5,'0')}`,artist:'UI fixture'}))) });
  await reload();
  await until(() => evaluate(`document.body.innerText.includes('场景分析') && !document.body.innerText.includes('正在加载本地曲库')`), '大曲库加载');
  await click('曲库');
  await until(() => evaluate(`Number(document.querySelector('[data-virtual-count]')?.dataset.virtualCount)>=5000`), '五千首虚拟列表');
  assert.ok(await evaluate(`document.body.innerText.includes('本次新增 0 首')`));
  assert.ok(await evaluate(`document.querySelectorAll('[data-virtual-count] [role="row"]').length < 40`));
  const first = await evaluate(`document.querySelector('[data-virtual-count] [role="row"]').innerText`);
  await evaluate(`(() => {const c=document.querySelector('[data-track-scroll]'); c.scrollTop=c.scrollHeight; c.dispatchEvent(new Event('scroll'));})()`);
  await until(() => evaluate(`document.querySelector('[data-virtual-count] [role="row"]').innerText !== ${JSON.stringify(first)}`), '虚拟滚动到末尾');
  assert.ok(await evaluate(`document.querySelectorAll('[data-virtual-count] [role="row"]').length < 40`));
  checked('五千首曲库仅渲染视窗行，滚动后正确切换');
  await screenshot('maintenance-library.png');

  await click('全选当前筛选（5020 首）');
  await until(() => evaluate(`document.querySelector('[aria-label="已选曲目数量"]')?.textContent === '已选 5020 首'`), '全选包含未渲染曲目');
  await click('取消选择');
  assert.equal(await evaluate(`!!document.querySelector('[aria-label="已选曲目数量"]')`), false);
  const search = `document.querySelector('input[aria-label="搜索歌名、歌手、专辑、曲风或个人标签"]')`;
  await evaluate(`(() => { const el=${search}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'Virtual 0000'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await click('全选当前筛选（10 首）');
  await until(() => evaluate(`document.querySelector('[aria-label="已选曲目数量"]')?.textContent === '已选 10 首'`), '全选仅包含当前筛选');
  await click('取消选择');
  await evaluate(`(() => { const el=${search}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'no-matching-fixture'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await until(() => evaluate(`[...document.querySelectorAll('button')].find((b)=>b.textContent.trim()==='全选当前筛选（0 首）')?.disabled === true`), '空结果禁止全选');
  await evaluate(`(() => { const el=${search}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,''); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await click('场景分析');
  await click('全选当前筛选（5020 首）');
  await until(() => evaluate(`document.querySelector('[aria-label="已选曲目数量"]')?.textContent === '已选 5020 首'`), '场景分析全选');
  await screenshot('select-all.png');
  await click('取消选择');
  checked('看板和曲库全选覆盖未渲染行、遵循筛选且可取消，空结果禁用');

  const originalFixture = await request('/songs');
  originalFixture.songs = originalFixture.songs.map((s, i) => i < 3 ? { ...s, platform: 'netease', platformTrackId: `original-fixture-${i}` } : s);
  const originals = [{ id: 'original-a', name: '通勤收藏', platform: 'netease', trackCount: 1, canAppend: true }, { id: 'original-b', name: '钢琴与电影', platform: 'netease', trackCount: 2, canAppend: false }];
  let directPreviews = 0;
  intercept = async ({ requestId, request: req }) => {
    const path = new URL(req.url).pathname;
    if (path === '/api/songs') return fulfill(requestId, originalFixture);
    if (path === '/api/sync/plan') {
      const body = JSON.parse(req.postData); assert.equal(body.targetPlaylistId, 'original-a'); assert.equal(body.songIds.length, 2); directPreviews++;
      const tracks = originalFixture.songs.filter((s) => body.songIds.includes(s.id));
      const entry = { playlist: 'daily', playlistName: '通勤收藏', platformPlaylistId: 'original-a', action: 'append', tracks, existingTracks: 0, candidatePlaylists: originals };
      return fulfill(requestId, { directTargetPlaylistId: 'original-a', planId: 'direct-original-plan', platform: 'netease', accountId: 'ui-original-account', totalTracks: 2, willCreate: [entry], targets: [entry], skipped: [], guardrails: ['只追加到已选原歌单'] });
    }
    if (path.endsWith('/playlist-library')) return fulfill(requestId, { platform: 'netease', accountId: 'ui-original-account', fetchedAt: new Date().toISOString(), playlists: originals });
    const second = path.endsWith('/original-b');
    return fulfill(requestId, { playlist: originals[second ? 1 : 0], songs: second ? originalFixture.songs.slice(0, 2) : originalFixture.songs.slice(0, 1), fetchedAt: new Date().toISOString() });
  };
  await send('Fetch.enable', { patterns: [{ urlPattern: '*://*/api/songs' }, { urlPattern: '*://*/api/platforms/netease/playlist-library*' }, { urlPattern: '*://*/api/sync/plan' }] });
  await reload();
  await until(() => evaluate(`document.querySelector('header h1')?.textContent==='我的歌单' && document.querySelector('[aria-label="原歌单歌曲"] [data-virtual-count]')?.dataset.virtualCount==='1'`), '默认还原原有歌单');
  await screenshot('my-playlists.png');
  await evaluate(`document.querySelector('[aria-label="账号原有歌单"] button:nth-child(2)').click()`);
  await until(() => evaluate(`document.querySelector('[aria-label="原歌单歌曲"] [data-virtual-count]')?.dataset.virtualCount==='2'`), '同曲保留多歌单归属');
  assert.equal(await evaluate(`[...document.querySelectorAll('button')].find((b)=>b.textContent.trim()==='加入歌曲到此歌单').disabled`), true);
  await evaluate(`document.querySelector('[aria-label="账号原有歌单"] button:first-child').click()`);
  await until(() => evaluate(`document.querySelector('[aria-label="原歌单歌曲"] [data-virtual-count]')?.dataset.virtualCount==='1'`), '返回自建原歌单');
  await click('加入歌曲到此歌单');
  await click('全选匹配 2 首');
  await click('预览加入已有歌单');
  await until(() => evaluate(`document.querySelector('dialog')?.innerText.includes('ui-original-account')`), '选歌后预览追加到原歌单');
  assert.ok(directPreviews >= 1);
  assert.equal(await evaluate(`document.querySelector('dialog select[aria-label="目标歌单"]').value`), 'original-a');
  await screenshot('add-to-existing.png');
  await evaluate(`document.querySelector('dialog button[aria-label="关闭"]').click()`);
  await send('Fetch.disable'); intercept = null;
  checked('我的歌单保留原名称、多重成员关系与顺序，自建歌单支持选歌后预览追加');

  const archiveFixture = await request('/songs');
  archiveFixture.songs[0] = { ...archiveFixture.songs[0], platform: 'netease', syncReceipts: [{ platform: 'netease', accountId: 'ui-fake-account', playlistId: 'ui-saved-playlist', scene: archiveFixture.songs[0].target_playlist, syncedAt: new Date().toISOString() }] };
  const archivedTitle = archiveFixture.songs[0].title;
  intercept = async ({ requestId }) => fulfill(requestId, archiveFixture);
  await send('Fetch.enable', { patterns: [{ urlPattern: '*://*/api/songs' }] });
  await reload();
  await click('场景分析');
  await until(() => evaluate(`[...document.querySelectorAll('button')].some((b)=>b.textContent.trim()==='全选当前筛选（5019 首）')`), '看板默认隐藏已同步');
  await click('已同步 1 首');
  await until(() => evaluate(`document.querySelector('[data-virtual-count]')?.dataset.virtualCount==='1' && document.querySelector('[data-virtual-count]').innerText.includes(${JSON.stringify(archivedTitle)})`), '已同步曲库独立视图');
  assert.ok(await evaluate(`!!document.querySelector('button[aria-current="page"]') && document.querySelector('button[aria-current="page"]').innerText.includes('曲库')`));
  await click('显示全部 5020 首');
  await until(() => evaluate(`document.querySelector('[data-virtual-count]')?.dataset.virtualCount==='5020'`), '完整曲库保留归档曲目');
  await click('待同步 5019 首');
  await until(() => evaluate(`document.querySelector('[data-virtual-count]')?.dataset.virtualCount==='5019'`), '待同步视图排除成功项');
  checked('默认收起已同步歌曲，独立曲库入口查看并可显示全部，原数据保留');
  await screenshot('synced-views.png');
  await send('Fetch.disable'); intercept = null;

  const snapshot = (await request('/maintenance/snapshot', 'POST')).name;
  await stop(server);
  await writeFile(join(dataDir, 'library.json'), '{broken', 'utf8');
  server = start(process.execPath, ['--import', 'tsx', 'src/index.ts'], join(root, 'apps/server'), serverEnv);
  await until(async () => (await fetch(`${base}/health`)).ok, '损坏曲库启动');
  await reload();
  await until(() => evaluate(`document.body.innerText.includes('曲库或配置文件损坏') && document.body.innerText.includes('曲库快照与恢复')`), '损坏文件恢复入口');
  assert.equal(await readFile(join(dataDir, 'library.json'), 'utf8'), '{broken');
  await screenshot('recovery.png');
  await evaluate(`(() => { const el = document.querySelector('select[aria-label="选择曲库快照"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,${JSON.stringify(snapshot)}); el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await click('恢复所选快照');
  await until(() => evaluate(`document.body.innerText.includes('场景分析') && !document.body.innerText.includes('本地服务未连接')`), '恢复曲库');
  checked('损坏曲库保留原文件，界面可恢复快照并重连');
  assert.deepEqual(errors, []); checked('无浏览器运行时异常与横向溢出');
  console.log(`\n${checks} 项 UI 验证通过；全程使用临时数据和本地假模型。`);
} catch (error) {
  console.error(logs.join('').slice(-6000)); throw error;
} finally {
  ws?.close(); await Promise.all(processes.map(stop)); await new Promise((r) => fakeAi.close(r));
  // Only remove the exact directory returned by mkdtemp.
  if (resolve(temp).startsWith(resolve(tmpdir()) + '\\') || resolve(temp).startsWith(resolve(tmpdir()) + '/')) await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
