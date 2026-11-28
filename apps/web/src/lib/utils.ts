import type { CSSProperties } from 'react';
import { clsx, type ClassValue } from 'clsx';
import type { EnergyLevel, LanguageTag, PlatformId, TargetPlaylist } from '@musicmanage/shared';

export function cn(...inputs: ClassValue[]): string {
  return clsx(inputs);
}

/** 场景色 → 内联样式变量，供 Tailwind 之外的动态着色使用 */
export function sceneVars(accent: string): CSSProperties {
  return { '--scene-accent': accent } as CSSProperties;
}

export const SCENE_TEXT: Record<TargetPlaylist, string> = {
  focus: 'text-focus',
  midnight: 'text-midnight',
  daily: 'text-daily',
  hype: 'text-hype',
  quirky: 'text-quirky',
};

export const SCENE_BG: Record<TargetPlaylist, string> = {
  focus: 'bg-focus',
  midnight: 'bg-midnight',
  daily: 'bg-daily',
  hype: 'bg-hype',
  quirky: 'bg-quirky',
};

export const SCENE_HEX: Record<TargetPlaylist, string> = {
  focus: '#5eead4',
  midnight: '#818cf8',
  daily: '#fbbf24',
  hype: '#fb7185',
  quirky: '#c084fc',
};

export const ENERGY_LABEL: Record<EnergyLevel, string> = {
  1: '静默',
  2: '低',
  3: '中',
  4: '高',
  5: '爆',
};

export const VOCAL_LABEL: Record<string, string> = {
  none: '无人声',
  low: '少量人声',
  medium: '中等人声',
  high: '人声主导',
};

export const BPM_LABEL: Record<string, string> = {
  slow: '慢速',
  mid: '中速',
  fast: '快速',
};

export const PLATFORM_META: Record<PlatformId, { label: string; short: string; color: string }> = {
  netease: { label: '网易云音乐', short: 'NE', color: '#f0565f' },
  qq: { label: 'QQ 音乐', short: 'QQ', color: '#34d399' },
  manual: { label: '手动导入', short: 'TX', color: '#94a3b8' },
};

export const LANGUAGE_META: Record<LanguageTag, { label: string; glyph: string }> = {
  zh: { label: '华语', glyph: '华' },
  ja: { label: '日语', glyph: '日' },
  en: { label: '欧美', glyph: 'EN' },
  instrumental: { label: '纯音乐', glyph: '♪' },
  other: { label: '其他', glyph: '∅' },
};

export const CONFIDENCE_META = {
  high: { label: '高', tone: 'text-positive', dot: 'bg-positive' },
  medium: { label: '中', tone: 'text-caution', dot: 'bg-caution' },
  low: { label: '低', tone: 'text-hype', dot: 'bg-hype' },
} as const;

export function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return '—';
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

export function percent(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 100);
}

export function initials(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '?';
  // 中文取首字，英文取首字母
  const first = [...trimmed][0];
  return /[\u4e00-\u9fa5]/.test(first) ? first : trimmed.slice(0, 2).toUpperCase();
}

/** 依据标题稳定生成一个色相，让每首歌的封面占位块互不重复但可复现 */
export function hueFor(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 360;
  }
  return hash;
}

/** 浏览器端下载：导出跟随当前筛选，不需要再往后端要一份 */
export function downloadFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 让浏览器有机会开始下载后再释放
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function todayStamp(): string {
  return new Date().toISOString().slice(0, 10);
}
