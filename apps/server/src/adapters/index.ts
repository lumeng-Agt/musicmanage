/**
 * 适配器注册表。
 *
 * Phase 3：netease 已接通（@neteasecloudmusicapienhanced/api）。
 * Phase 4：qq 已接通（qq-music-cli 子进程桥接）。
 *
 * 两个适配器都在运行时惰性探测可用性：
 * - netease：库已安装即可用，未登录时 checkLoginStatus 返回 false
 * - qq：CLI 未安装时 implemented 仍为 true（能力上支持），但调用会给出
 *       「请先安装 qq-music-cli」的可读提示，而不是抛难懂的 spawn 错误
 */
import type { AdapterPlatform, MusicPlatformAdapter } from './types.js';
import { createNeteaseAdapter, type NeteaseAdapter } from './neteaseAdapter.js';
import { createQqAdapter, type QqCliAdapter } from './qqAdapter.js';

const netease = createNeteaseAdapter();
const qq = createQqAdapter();

const registry = new Map<AdapterPlatform, MusicPlatformAdapter>([
  ['netease', netease],
  ['qq', qq],
]);

export function getAdapter(platform: AdapterPlatform): MusicPlatformAdapter {
  const adapter = registry.get(platform);
  if (!adapter) throw new Error(`未知平台: ${platform}`);
  return adapter;
}

export function getNetease(): NeteaseAdapter {
  return netease;
}

export function getQq(): QqCliAdapter {
  return qq;
}

export function listAdapters(): MusicPlatformAdapter[] {
  return [...registry.values()];
}

export function adapterSummary() {
  return listAdapters().map((adapter) => ({
    platform: adapter.platform,
    displayName: adapter.displayName,
    implemented: adapter.implemented,
    capabilities: adapter.capabilities,
  }));
}

/** 带运行时可用性的摘要（qq 需要探测 CLI 是否安装） */
export async function adapterSummaryWithRuntime() {
  const qqAvailable = await qq.isAvailable();
  return listAdapters().map((adapter) => ({
    platform: adapter.platform,
    displayName: adapter.displayName,
    implemented: adapter.implemented,
    capabilities: adapter.capabilities,
    runtime: {
      // QQ 的写能力依赖 CLI 是否装好
      ready: adapter.platform === 'qq' ? qqAvailable : true,
      hint:
        adapter.platform === 'qq' && !qqAvailable
          ? '未检测到 qqmusic 命令，请安装 qq-music-cli 或设置 QQMUSIC_BIN'
          : null,
    },
  }));
}
