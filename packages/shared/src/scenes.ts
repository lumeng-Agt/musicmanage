import type { EnergyLevel, SongItem, TargetPlaylist, VocalDensity, Settings } from './types.js';
import { DEFAULT_PREFERENCES } from './maintenance.js';

/**
 * 五张主歌单的静态定义。
 *
 * 顺序即展示顺序（能量从低到高，quirky 作为异类殿后）。
 * `accent` 是 UI 用的场景色，跑道色板与能量一致：越低越冷、越高越暖。
 */
export const SCENES: ReadonlyArray<{
  id: TargetPlaylist;
  name: string;
  zh: string;
  en: string;
  energyRange: string;
  tagline: string;
  description: string;
  accent: string;
  accentSoft: string;
  glyph: string;
}> = [
  {
    id: 'focus',
    name: '专注',
    zh: '专注 / 留白',
    en: 'Deep Focus',
    energyRange: 'E1–E2',
    tagline: '把世界调成静音',
    description: '低能量、纯器乐或极少人声，无突兀鼓点。OST、Ambient、Lo-fi、轻后摇。',
    accent: '#5eead4',
    accentSoft: 'rgba(94, 234, 212, 0.14)',
    glyph: '◐',
  },
  {
    id: 'midnight',
    name: '深夜',
    zh: '深夜 / 沉浸',
    en: 'After Hours',
    energyRange: 'E1–E2',
    tagline: '情绪比夜色更浓',
    description: '低能量但人声为主，情绪低落、温柔或迷幻。抒情、民谣、R&B、Dream Pop。',
    accent: '#818cf8',
    accentSoft: 'rgba(129, 140, 248, 0.14)',
    glyph: '☾',
  },
  {
    id: 'daily',
    name: '日常',
    zh: '日常 / 律动',
    en: 'Daily Rotate',
    energyRange: 'E3',
    tagline: '顺手，不吵，不闷',
    description: '中等能量、节奏轻快顺耳。City Pop、流行、轻电音、Indie Pop。',
    accent: '#fbbf24',
    accentSoft: 'rgba(251, 191, 36, 0.14)',
    glyph: '◈',
  },
  {
    id: 'hype',
    name: '高能',
    zh: '高能 / 提神',
    en: 'Overdrive',
    energyRange: 'E4–E5',
    tagline: '把音量推到 11',
    description: '强鼓点、高 BPM、高张力。硬核电音、燃系日摇/ACG、说唱、重摇滚。',
    accent: '#fb7185',
    accentSoft: 'rgba(251, 113, 133, 0.14)',
    glyph: '⚡',
  },
  {
    id: 'quirky',
    name: '奇趣',
    zh: '奇趣 / 异类',
    en: 'Oddities',
    energyRange: 'EX',
    tagline: '规则之外的那一格',
    description: '编曲怪诞、情绪跳跃、难以归类。Math Rock、Hyperpop、实验电子、抽象神曲。',
    accent: '#c084fc',
    accentSoft: 'rgba(192, 132, 252, 0.14)',
    glyph: '✳',
  },
] as const;

export const SCENE_IDS: ReadonlyArray<TargetPlaylist> = SCENES.map((s) => s.id);

export const SCENE_BY_ID: Record<TargetPlaylist, (typeof SCENES)[number]> = Object.fromEntries(
  SCENES.map((s) => [s.id, s]),
) as Record<TargetPlaylist, (typeof SCENES)[number]>;

export function isTargetPlaylist(value: unknown): value is TargetPlaylist {
  return typeof value === 'string' && (SCENE_IDS as readonly string[]).includes(value);
}

export function sceneLabel(id: TargetPlaylist): string {
  const scene = SCENE_BY_ID[id];
  return scene ? `${scene.zh}` : id;
}

/** 单曲是否具备「可以进入确定性映射」的完整字段 */
export function isMappable(song: Pick<SongItem, 'energy' | 'vocal_density'>): boolean {
  return typeof song.energy === 'number' && typeof song.vocal_density === 'string';
}

/**
 * 强制映射优先级（代码写死，AI 不参与归类）。
 *
 * 1. is_experimental === true            -> quirky
 * 2. vocal_density === 'none' && E <= 2  -> focus
 * 3. energy >= 4                         -> hype
 * 4. energy <= 2 && vocal_density != none-> midnight
 * 5. 其余                                 -> daily
 *
 * 注意顺序：先判 quirky 再判能量，所以高能量实验曲仍归 quirky；
 * 判 focus 时 vocal_density 必须是 'none'，因此 E<=2 的人声曲会落到 midnight。
 */
export function mapScene(song: {
  is_experimental?: boolean;
  vocal_density?: VocalDensity;
  energy?: EnergyLevel;
}, preferences?: Settings['preferences']): TargetPlaylist {
  const rules = { ...DEFAULT_PREFERENCES, ...preferences };
  const { is_experimental, vocal_density, energy } = song;

  const hasEnergy = typeof energy === 'number';
  const vocalIsNone = vocal_density === 'none' || (rules.allowLowVocals && vocal_density === 'low');
  const vocalHasVoice = typeof vocal_density === 'string' && vocal_density !== 'none';

  if (is_experimental === true) return 'quirky';
  if (hasEnergy && energy <= rules.focusMaxEnergy && vocalIsNone) return 'focus';
  if (hasEnergy && energy >= rules.hypeMinEnergy) return 'hype';
  if (hasEnergy && energy <= 2 && vocalHasVoice) return 'midnight';
  return 'daily';
}

/** 给 UI 展示用：说明这条曲目为什么落在这一格 */
export function explainMapping(song: {
  is_experimental?: boolean;
  vocal_density?: VocalDensity;
  energy?: EnergyLevel;
}): string {
  const { is_experimental, vocal_density, energy } = song;
  if (is_experimental === true) return '实验性编曲 → quirky（优先级 1）';
  if (typeof energy === 'number' && energy <= 2 && vocal_density === 'none')
    return `能量 ${energy} + 无人声 → focus（优先级 2）`;
  if (typeof energy === 'number' && energy >= 4) return `能量 ${energy} → hype（优先级 3）`;
  if (typeof energy === 'number' && energy <= 2 && vocal_density && vocal_density !== 'none')
    return `能量 ${energy} + 有人声 → midnight（优先级 4）`;
  return '其余情况 → daily（优先级 5）';
}
