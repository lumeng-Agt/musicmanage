/**
 * AI 打标：提示词构造 + 响应严格校验。
 *
 * 设计要点（对应需求里的「防幻觉」）：
 * 1. 只让模型输出 8 个听感字段，**不让它决定归类**——归类永远由 mapScene 计算，
 *    这样即使模型乱填，也不会污染歌单归属。
 * 2. 逐条校验：类型、枚举取值、能量 1-5 整数、mood 长度、confidence 三档。
 *    任何一条不合格就丢弃该条，不让脏数据进库。
 * 3. 冷门曲目鼓励 `confidence: 'low'`，把不确定性显式暴露给人工复核界面。
 */
import type { SongItem } from '@musicmanage/shared';

export interface TagResult {
  language: NonNullable<SongItem['language']>;
  vocal_density: NonNullable<SongItem['vocal_density']>;
  energy: NonNullable<SongItem['energy']>;
  bpm_feel: NonNullable<SongItem['bpm_feel']>;
  mood: string[];
  sub_genre: string;
  is_experimental: boolean;
  confidence: NonNullable<SongItem['confidence']>;
  reason: string;
}

const LANGUAGES = ['zh', 'ja', 'en', 'instrumental', 'other'] as const;
const VOCAL = ['none', 'low', 'medium', 'high'] as const;
const BPM = ['slow', 'mid', 'fast'] as const;
const CONFIDENCE = ['high', 'medium', 'low'] as const;

export const SYSTEM_PROMPT = `你是音乐听感分析专家。根据歌曲的曲名、歌手、专辑与已知曲风，推断它作为「背景音乐」被收听时的听感属性。

严格输出 JSON，格式为 {"results": [ ... ]}，results 数组必须与输入歌曲**一一对应且顺序一致**，每项包含：

- "id": 原样回填输入的 id，不得改动
- "language": "zh" | "ja" | "en" | "instrumental" | "other"
  · instrumental 指无人声的纯器乐；无法判断语种用 other
- "vocal_density": "none" | "low" | "medium" | "high"
  · 人声在整曲中的占比与存在感。纯器乐必须为 none；只有采样垫底、和声点缀用 low
- "energy": 1 到 5 的整数
  · 1 = 极静（环境、冥想、钢琴独奏）
  · 2 = 安静（抒情、慢板、Lo-fi）
  · 3 = 中等（City Pop、普通流行、轻电音）
  · 4 = 高（摇滚、说唱、舞曲）
  · 5 = 极爆（硬核电音、金属、燃系日摇）
- "bpm_feel": "slow" | "mid" | "fast" —— 听感速度，不是精确 BPM
- "mood": 2 到 3 个中文词，描述情绪与场景感，每个词 2 到 4 个字
- "sub_genre": 中文为主的细分曲风，可带斜杠，例如 "City Pop"、"燃系 J-Rock / ACG"
- "is_experimental": 布尔值
  · 编曲结构反常、音色怪诞、刻意打破流行范式（Hyperpop、Math Rock、实验电子、噪音、拼贴）为 true
  · 常规流行、摇滚、民谣、OST 为 false
- "confidence": "high" | "medium" | "low"
  · high = 你熟悉这首曲目或该艺人的风格，判断有把握
  · medium = 只能按曲风与艺人类型推断
  · **low = 冷门曲目、同人作品、纯音乐且信息极少、曲名无法判断风格**
  · **宁可标 low，也不要编造。不确定时必须用 low**
- "reason": 一句话说明判断依据，不超过 40 个汉字，提到你实际用到的线索

铁律：
1. 不要编造精确 BPM 数值、发行年份、获奖情况等你无法从输入确认的信息
2. 不要输出 id 以外的任何标识，不要输出 target_playlist，归类由系统计算
3. results 的长度与顺序必须与输入完全一致，不得遗漏或合并`;

export interface TagInput {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
}

export function buildUserPrompt(songs: TagInput[]): string {
  const lines = songs.map((song, index) => {
    const parts = [
      `${index + 1}. id=${song.id}`,
      `曲名《${song.title}》`,
      `歌手 ${song.artist}`,
    ];
    if (song.album) parts.push(`专辑《${song.album}》`);
    if (song.durationMs) parts.push(`时长 ${Math.round(song.durationMs / 1000)} 秒`);
    return parts.join(' | ');
  });
  return `请分析以下 ${songs.length} 首歌曲，按顺序返回 results 数组：\n\n${lines.join('\n')}`;
}

// ---------------- Phase 2.5：联网复核专用提示词 ----------------

/**
 * 复核用的系统提示词。
 *
 * 与初次打标的关键区别：这次手里有外部证据（热评/标签/歌词/搜索摘要）。
 * 因此提示词的重点从「凭曲名猜」变成「从证据里提取可用信息，并且拒绝噪音」。
 *
 * 需求里明确要求忽略「个人故事与无意义打卡」——这条必须在系统提示词里
 * 反复强调，因为热评里这类内容占比很高（实测确实如此）。
 */
export const REVIEW_SYSTEM_PROMPT = `你是音乐听感分析专家，正在做「联网复核」：你手上除了歌曲基本信息，还有从网络采集到的外部证据（网易云热评、Last.fm 标签、歌词情况、搜索摘要）。

你的任务：**只从证据中提取与音乐本身相关的客观信息**，重新判断这首歌作为「背景音乐」被收听时的听感属性。

## 证据使用规则（最重要）

**必须忽略的内容**：
- 个人故事、恋爱回忆、失恋经历、考研/加班/深夜情绪等私人叙事
- 无意义打卡：「打卡」「签到」「前排」「来了」「好听」「收藏了」「第一」
- 纯粹的情感宣泄、玩梗、复制粘贴的段子
- 歌手八卦、粉丝控评、与他人比较的引战内容

**应当采信的内容**：
- 明确提到曲风、乐器、编曲的（「后摇」「City Pop」「钢琴铺底」「808 鼓组」「失真吉他」）
- 明确提到节奏、速度、编曲密度的（「前奏很长」「鼓点很密」「全程慢板」）
- 明确提到人声特征的（「全程无词」「女声吟唱」「说唱」「和声垫底」）
- 明确提到适用场景的（「适合写代码」「适合睡前」「健身房」）——这类可佐证能量档位
- Last.fm 标签：这是最客观的体裁信号，优先级高于热评
- 歌词有无：**有正式歌词说明不是纯器乐**；无歌词且是纯音乐作品，应倾向于 instrumental

**证据不足时**：不要因为「多跑了一次复核」就强行提高 confidence。如果证据里只有噪音或与音乐无关的内容，保持低置信度，并在 reason 里说明「外部情报无有效信息」。

## 输出格式

严格输出 JSON，格式为 {"results": [ ... ]}，每项包含：

- "id": 原样回填输入的 id
- "language": "zh" | "ja" | "en" | "instrumental" | "other"
  · 有歌词时按歌词语种判断；证据显示无歌词或纯器乐用 instrumental
- "vocal_density": "none" | "low" | "medium" | "high"
  · 纯器乐必须为 none；只有和声点缀用 low
- "energy": 1 到 5 的整数
  · 1 = 极静（环境、冥想、钢琴独奏） · 2 = 安静（抒情、慢板、Lo-fi）
  · 3 = 中等（City Pop、普通流行、轻电音） · 4 = 高（摇滚、说唱、舞曲）
  · 5 = 极爆（硬核电音、金属、燃系日摇）
- "bpm_feel": "slow" | "mid" | "fast"
- "mood": 2 到 3 个中文词，每个 2 到 4 个字
- "sub_genre": 中文为主的细分曲风，可带斜杠
- "is_experimental": 布尔值（编曲反常、音色怪诞为 true）
- "confidence": "high" | "medium" | "low"
  · high = 证据里有明确的曲风/乐器/节奏描述，或 Last.fm 标签明确
  · medium = 证据只有部分可用信息，需要结合曲名推断
  · low = 证据全是噪音、与音乐无关，或仅有模糊暗示
  · **只有证据真正支撑时才给 high。复核过不等于更可信**
- "reason": 一句话说明依据，不超过 50 个汉字，**必须提到你实际采信了什么证据**
  · 好例子：「Last.fm 标签 post-rock 与 ambient，热评提到长前奏与无词吟唱，判为纯器乐后摇」
  · 坏例子：「综合网络信息判断」（没有指出用了什么）

## 铁律

1. 不要编造证据里没有的信息（BPM 数值、发行年份、获奖情况）
2. 不要输出 target_playlist，归类由系统规则计算
3. results 长度与顺序必须与输入完全一致
4. 热评里的个人故事一律不采信，哪怕它写得很动人`;

/** 复核时的用户提示：每首带一块证据 */
export function buildReviewPrompt(
  items: Array<TagInput & { evidenceText: string }>,
): string {
  const blocks = items.map((item, index) => {
    // 首行刻意保持与 buildUserPrompt 相同的 `N. id=xxx | 曲名《...》 | 歌手 ...` 格式，
    // 这样任何按行解析的工具（含本地 stub、离线回放脚本）都能复用同一套正则。
    const head = [
      `${index + 1}. id=${item.id}`,
      `曲名《${item.title}》`,
      `歌手 ${item.artist}`,
    ];
    if (item.album) head.push(`专辑《${item.album}》`);
    if (item.durationMs) head.push(`时长 ${Math.round(item.durationMs / 1000)} 秒`);

    const evidence = item.evidenceText.trim()
      ? item.evidenceText.trim()
      : '（本次未采集到任何有效外部情报）';

    return `${head.join(' | ')}\n${evidence}`;
  });

  return `请复核以下 ${items.length} 首歌曲。每首附有本次采集到的外部证据，请按顺序返回 results 数组：\n\n${blocks.join('\n\n')}`;
}


function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function clampEnergy(value: unknown): 1 | 2 | 3 | 4 | 5 | null {
  const num = typeof value === 'string' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  if (rounded < 1 || rounded > 5) return null;
  return rounded as 1 | 2 | 3 | 4 | 5;
}

/** 校验单条结果；不合格返回 null，由调用方计入 failed */
export function validateTag(raw: unknown): TagResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;

  if (!isOneOf(item.language, LANGUAGES)) return null;
  if (!isOneOf(item.vocal_density, VOCAL)) return null;
  if (!isOneOf(item.bpm_feel, BPM)) return null;
  if (!isOneOf(item.confidence, CONFIDENCE)) return null;

  const energy = clampEnergy(item.energy);
  if (energy === null) return null;

  if (typeof item.is_experimental !== 'boolean') return null;
  if (typeof item.sub_genre !== 'string' || !item.sub_genre.trim()) return null;
  if (typeof item.reason !== 'string' || !item.reason.trim()) return null;

  if (!Array.isArray(item.mood)) return null;
  const mood = item.mood
    .filter((m): m is string => typeof m === 'string' && Boolean(m.trim()))
    .map((m) => m.trim())
    .slice(0, 3);
  if (mood.length < 2) return null;

  // 纯器乐却报有人声，属于自相矛盾，直接丢弃
  if (item.language === 'instrumental' && item.vocal_density !== 'none') return null;

  return {
    language: item.language,
    vocal_density: item.vocal_density,
    energy,
    bpm_feel: item.bpm_feel,
    mood,
    sub_genre: item.sub_genre.trim().slice(0, 40),
    is_experimental: item.is_experimental,
    confidence: item.confidence,
    reason: item.reason.trim().slice(0, 120),
  };
}

/**
 * 解析模型返回的 JSON，按 id 对齐回输入。
 * 模型偶尔会返回裸数组、或包一层别的键名，这里做有限容错但不猜内容。
 */
export function parseTagResponse(
  content: string,
  expectedIds: string[],
): { tags: Map<string, TagResult>; invalidIds: string[]; missingIds: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return {
      tags: new Map(),
      invalidIds: [],
      missingIds: [...expectedIds],
    };
  }

  let list: unknown[] = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const candidate = obj.results ?? obj.songs ?? obj.data;
    if (Array.isArray(candidate)) list = candidate;
  }

  const expected = new Set(expectedIds);
  const tags = new Map<string, TagResult>();
  const invalidIds: string[] = [];

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const id = (raw as Record<string, unknown>).id;
    if (typeof id !== 'string' || !expected.has(id)) continue;
    const tag = validateTag(raw);
    if (tag) tags.set(id, tag);
    else invalidIds.push(id);
  }

  const missingIds = expectedIds.filter((id) => !tags.has(id) && !invalidIds.includes(id));
  return { tags, invalidIds, missingIds };
}

/** 按 settings.batchSize 切批 */
export function chunkSongs<T>(songs: T[], size: number): T[][] {
  const safeSize = Math.max(1, Math.min(40, Math.floor(size) || 16));
  const chunks: T[][] = [];
  for (let i = 0; i < songs.length; i += safeSize) {
    chunks.push(songs.slice(i, i + safeSize));
  }
  return chunks;
}
