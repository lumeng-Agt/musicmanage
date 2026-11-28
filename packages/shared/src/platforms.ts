import type { LanguageTag, PlatformId } from './types.js';

/** 平台标识与展示信息 */
export const PLATFORMS: ReadonlyArray<{
  id: PlatformId;
  name: string;
  short: string;
  accent: string;
  note: string;
}> = [
  { id: 'netease', name: '网易云音乐', short: 'NE', accent: '#f0565f', note: '扫码登录 · Phase 3' },
  { id: 'qq', name: 'QQ 音乐', short: 'QQ', accent: '#34d399', note: 'CLI 桥接 · Phase 4' },
  { id: 'manual', name: '手动导入', short: 'TX', accent: '#94a3b8', note: '文本 / CSV / JSON' },
] as const;

export const LANGUAGES: ReadonlyArray<{
  id: LanguageTag;
  label: string;
  glyph: string;
}> = [
  { id: 'zh', label: '华语', glyph: '华' },
  { id: 'ja', label: '日语', glyph: '日' },
  { id: 'en', label: '欧美', glyph: 'EN' },
  { id: 'instrumental', label: '纯音乐', glyph: '♪' },
  { id: 'other', label: '其他', glyph: '?' },
] as const;

export function platformName(id: PlatformId): string {
  return PLATFORMS.find((p) => p.id === id)?.name ?? id;
}

export function languageLabel(id: LanguageTag | undefined): string {
  if (!id) return '未标注';
  return LANGUAGES.find((l) => l.id === id)?.label ?? id;
}
