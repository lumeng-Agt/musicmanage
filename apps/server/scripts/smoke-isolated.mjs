/**
 * 在隔离实例上跑冒烟测试（不碰用户真实数据）。
 *
 * 背景：冒烟测试为了有确定的断言起点会 reset-mock。直接对着 8787
 * 跑会覆盖用户的真实曲库，而打标结果无法从平台恢复（平台只存曲目，
 * 不存听感标签）。所以这里起一个独立数据目录 + 独立端口的后端。
 *
 * 注意：子进程输出写入日志文件而不是继承 stdio。
 * 继承 stdio 在被管道捕获（CI / `| Select-Object`）时会挂住不退出。
 *
 * 用法：pnpm --filter @musicmanage/server smoke:isolated
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, openSync, closeSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const serverRoot = join(here, '..');
const PORT = process.env.SMOKE_ISOLATED_PORT ?? '8789';
const dataDir = mkdtempSync(join(tmpdir(), 'mm-smoke-'));
const logPath = join(dataDir, 'output.log');

const logFd = openSync(logPath, 'w');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const children = [];

function start(args, env = {}) {
  const child = spawn(process.execPath, args, {
    cwd: serverRoot,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
    env: { ...process.env, ...env },
  });
  children.push(child);
  return child;
}

let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const child of children) {
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } else {
        child.kill('SIGKILL');
      }
    } catch {
      /* 已退出 */
    }
  }
  try {
    closeSync(logFd);
  } catch {
    /* 已关闭 */
  }
}

function tailLog(lines = 40) {
  try {
    const text = readFileSync(logPath, 'utf8');
    return text.split('\n').slice(-lines).join('\n');
  } catch {
    return '(无日志)';
  }
}

async function waitForHealth(url, attempts = 80) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await sleep(500);
  }
  return false;
}

console.log(`\n隔离冒烟：端口 ${PORT}`);

// 1. 起隔离后端
start(['--import', 'tsx', 'src/index.ts'], {
  PORT,
  MUSICMANAGE_DATA_DIR: dataDir,
  MUSICMANAGE_ALLOW_RESET: '1',
});

const base = `http://127.0.0.1:${PORT}`;
if (!(await waitForHealth(base))) {
  console.error('✗ 隔离后端启动失败\n');
  console.error(tailLog());
  cleanup();
  process.exit(1);
}

// 2. 对隔离实例跑 smoke
console.log('隔离后端已就绪，开始冒烟…\n');
const smoke = start(['--import', 'tsx', 'scripts/smoke.ts'], {
  SMOKE_BASE: base,
  MUSICMANAGE_ALLOW_RESET: '1',
});

const code = await new Promise((resolve) => {
  const timer = setTimeout(() => resolve(124), 120000);
  smoke.on('exit', (c) => {
    clearTimeout(timer);
    resolve(c ?? 1);
  });
});

// 3. 回显冒烟输出（它是写进同一个日志文件的）
console.log(tailLog(80));

cleanup();
try {
  rmSync(dataDir, { recursive: true, force: true });
} catch {
  /* Windows 偶发占用，忽略 */
}

if (code === 124) {
  console.error('\n✗ 冒烟超时');
} else if (code === 0) {
  console.log('\n✓ 隔离冒烟通过（真实曲库未被触碰）');
} else {
  console.error(`\n✗ 冒烟失败（退出码 ${code}）`);
}

process.exit(code);
