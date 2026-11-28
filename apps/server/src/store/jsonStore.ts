/**
 * 本地 JSON 存储：原子写入 + 串行化排队。
 *
 * 选择 JSON 而非 SQLite 的理由（Phase 1）：
 * - 零原生依赖，pnpm install 不会卡在 better-sqlite3 的 prebuild
 * - 数据量级（几百到几千首）完全够用，且可被用户直接查看/备份
 * - 后续若要换 SQLite，只需替换本文件的 read/write 实现，上层无感
 *
 * 重要：这里可能保存平台登录态相关的辅助信息，写入的是本地磁盘，
 * 绝不上传到任何第三方服务。
 */
import { mkdir, readFile, rename, open, readdir, copyFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LibraryState, Settings } from '@musicmanage/shared';
import { DEFAULT_PREFERENCES } from '@musicmanage/shared';

const here = dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.MUSICMANAGE_DATA_DIR
  ? resolve(process.env.MUSICMANAGE_DATA_DIR)
  : resolve(here, '..', '..', 'data');

const LIBRARY_FILE = join(DATA_DIR, 'library.json');
const SETTINGS_FILE = join(DATA_DIR, 'settings.json');

export const DEFAULT_SETTINGS: Settings = {
  preferences: DEFAULT_PREFERENCES,
  ai: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    batchSize: 16,
    temperature: 0.2,
  },
  sync: {
    chunkSize: 30,
    throttleMs: 1000,
    maxRetries: 2,
  },
  review: {
    lastfmApiKey: '',
    searchProvider: 'none',
    searchApiKey: '',
    timeoutMs: 8000,
  },
};

let writeChain: Promise<void> = Promise.resolve();

/** 串行化：避免并发写产生半截文件 */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = writeChain.then(task, task);
  writeChain = next.then(() => undefined, () => undefined);
  return next;
}

async function atomicWrite(path: string, payload: string): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  const tmp = `${path}.tmp`;
  const file = await open(tmp, 'w');
  try { await file.writeFile(payload, 'utf8'); await file.sync(); }
  finally { await file.close(); }
  await rename(tmp, path);
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    const raw = await readFile(path, 'utf8');
    return JSON.parse(raw) as T;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    if (error instanceof SyntaxError) {
      // 文件损坏：不静默丢弃，保留备份交给上层决定
      console.error(`[store] ${path} 解析失败，原文件已保留，停止加载:`, error.message);
      throw new Error(`曲库或配置文件损坏，已停止写入。请从快照恢复：${path}`);
    }
    throw error;
  }
}

export function emptyLibrary(): LibraryState {
  return {
    version: 1,
    songs: [],
    sourcePlaylists: [],
    updatedAt: new Date().toISOString(),
  };
}

export async function loadLibrary(): Promise<LibraryState> {
  const state = await readJson<LibraryState>(LIBRARY_FILE);
  if (!state) return emptyLibrary();
  if (!validLibrary(state)) {
    throw new Error('曲库结构无效，已停止写入。请从快照恢复。');
  }
  return {
    lastPull: state.lastPull,
    version: state.version ?? 1,
    songs: state.songs.map((s) => ({ ...s,
      humanReviewed: s.humanReviewed ?? s.analysisSource === 'manual',
      assignmentLocked: s.assignmentLocked ?? s.analysisSource === 'manual',
    })),
    sourcePlaylists: Array.isArray(state.sourcePlaylists) ? state.sourcePlaylists : [],
    updatedAt: state.updatedAt ?? new Date().toISOString(),
  };
}

function validLibrary(state: unknown): state is LibraryState {
  if (!state || typeof state !== 'object') return false;
  const songs = (state as LibraryState).songs;
  return Array.isArray(songs) && new Set(songs.map((s) => s?.id)).size === songs.length && songs.every((s) =>
    s && typeof s.id === 'string' && typeof s.title === 'string' && typeof s.artist === 'string' &&
    ['netease', 'qq', 'manual'].includes(s.platform) && ['pending', 'processing', 'done', 'error'].includes(s.status));
}

export function saveLibrary(state: LibraryState): Promise<void> {
  const payload = JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2);
  return enqueue(() => atomicWrite(LIBRARY_FILE, payload));
}

export async function loadSettings(): Promise<Settings> {
  const stored = await readJson<Partial<Settings>>(SETTINGS_FILE);
  return {
    preferences: { ...DEFAULT_PREFERENCES, ...stored?.preferences },
    ai: { ...DEFAULT_SETTINGS.ai, ...(stored?.ai ?? {}) },
    sync: { ...DEFAULT_SETTINGS.sync, ...(stored?.sync ?? {}) },
    review: { ...DEFAULT_SETTINGS.review, ...(stored?.review ?? {}) },
  };
}

export function saveSettings(settings: Settings): Promise<void> {
  return enqueue(() => atomicWrite(SETTINGS_FILE, JSON.stringify(settings, null, 2)));
}

/**
 * 返回给前端的设置要脱敏。
 *
 * 注意：这里把密钥 **整键移除**，而不是置空字符串——
 * 只要响应里存在这个键，任何前端日志/上报都可能把它带出去，
 * 而且会让「Key 是否已配置」出现「有键但为空」的歧义。
 * 前端只应通过 *_Set / *Length 判断状态。
 */
export function maskSettings(settings: Settings) {
  const { apiKey, ...aiRest } = settings.ai;
  const { lastfmApiKey, searchApiKey, ...reviewRest } = settings.review;
  return {
    ...settings,
    ai: {
      ...aiRest,
      apiKeySet: apiKey.trim().length > 0,
      apiKeyLength: apiKey.trim().length,
    },
    review: {
      ...reviewRest,
      lastfmApiKeySet: lastfmApiKey.trim().length > 0,
      searchApiKeySet: searchApiKey.trim().length > 0,
    },
  };
}

export const STORAGE_PATHS = { LIBRARY_FILE, SETTINGS_FILE };
export const hasLibraryFile = () => existsSync(LIBRARY_FILE);

/** 辅助状态也走相同的串行原子写入；文件名由应用代码指定。 */
export async function readData<T>(name: string, fallback: T): Promise<T> {
  if (!/^[a-z-]+\.json$/.test(name)) throw new Error('无效的状态文件名');
  return (await readJson<T>(join(DATA_DIR, name))) ?? fallback;
}
export function writeData(name: string, data: unknown): Promise<void> {
  if (!/^[a-z-]+\.json$/.test(name)) throw new Error('无效的状态文件名');
  return enqueue(() => atomicWrite(join(DATA_DIR, name), JSON.stringify(data, null, 2)));
}

export async function snapshotLibrary(reason: string): Promise<string | null> {
  return enqueue(async () => {
    const dir = join(DATA_DIR, 'snapshots');
    await mkdir(dir, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${reason.replace(/[^a-z-]/g, '')}-${randomUUID().slice(0, 8)}.json`;
    try { await copyFile(LIBRARY_FILE, join(dir, name)); return name; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  });
}
export async function listSnapshots(): Promise<string[]> {
  try { return (await readdir(join(DATA_DIR, 'snapshots'))).filter((n) => /^[\w.-]+\.json$/.test(n)).sort().reverse(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
export async function restoreSnapshot(name: string): Promise<LibraryState> {
  if (!/^[\w.-]+\.json$/.test(name) || !(await listSnapshots()).includes(name)) throw new Error('快照不存在');
  const state = await readJson<LibraryState>(join(DATA_DIR, 'snapshots', name));
  if (!validLibrary(state)) throw new Error('快照内容无效，未恢复');
  await snapshotLibrary('before-restore');
  await saveLibrary(state);
  return state;
}
