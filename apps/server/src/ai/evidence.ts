/**
 * Phase 2.5：多源情报采集。
 *
 * 目标：给「低置信度」曲目补充外部证据，让 LLM 能做出更有把握的判断。
 *
 * 设计约束（重要）：
 * 1. **完全可选**：网易云是默认源；Last.fm 与联网搜索需要用户自己配 Key，
 *    没配就静默跳过，绝不让整个复核失败。
 * 2. **每源独立超时**：一个源挂了不影响其它源，失败信息进 warnings 给用户看。
 * 3. **并发但有上限**：三个源并行抓，但用 Promise.allSettled 收集，
 *    任何单源异常都被吞掉并记录，不会 reject 整体。
 * 4. **不碰音乐平台的写入接口**：这里只读（搜索/热评/歌词），
 *    适配器层的「只增不删」约束同样适用于只读采集。
 */
import type { ReviewEvidence, Settings, SongItem } from '@musicmanage/shared';
import { getNetease } from '../adapters/index.js';
import { acousticMetadata } from './musicMetadata.js';

/** 评论里常见的无信息内容，采集阶段就丢掉，减少送进模型的噪音 */
const NOISE_PATTERNS = [
  /^[\d\s.。,，!！?？~～]+$/,
  /^(打卡|签到|前排|沙发|来了|好听|赞|收藏了|1|6+)$/u,
  /^(第一|沙发|板凳|地板)/u,
  /^(占楼|路过|飘过|留名)/u,
  // 纯情绪倾诉：道歉、喊话、比心、「我染上X了」这类，没有任何音乐信息
  /^(对不起|抱歉|谢谢|感谢|爱你|想你了|抱抱)/u,
  /我(染上|中毒|沦陷|爱死|哭死|听哭)/u,
  /(😭|😢|🥺|💔){2,}/u,
  /^(啊+|呜+|哇+|呀+)[\s!！。~～]*$/u,
  /^.{0,3}$/u,
];

/**
 * 判断一条评论是否值得作为证据。
 *
 * 需求明确要求「忽略评论区里的个人故事与无意义打卡」。
 * 这里做的是启发式过滤，不是完美分类——但把明显的噪音挡掉，
 * 比让模型自己去读 10 条「打卡」要可靠得多。
 *
 * 实测发现还有一类很难靠正则挡住：**看似在谈音乐、实则在写抒情散文**。
 * 这类交给系统提示词处理（明确要求只提取曲风/乐器/节奏），
 * 采集层只负责挡住那些一眼就与音乐无关的。
 */
export function isUsefulComment(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  for (const pattern of NOISE_PATTERNS) {
    if (pattern.test(trimmed)) return false;
  }
  // 太短的一般没信息量
  if (trimmed.length < 8) return false;
  return true;
}

/**
 * 音乐相关的实词。用于判断「留下来的评论里到底有没有音乐信息」。
 *
 * 为什么需要它：`isUsefulComment` 只能挡掉一眼无关的噪音，挡不住
 * 「好听」「每次进网易云像回家」这类**虽与音乐沾边但推不出任何听感属性**的话。
 * 一首歌 10 条热评全被保留、却没有一个词指向曲风/乐器/节奏时，
 * 仍然应该触发搜索兜底。
 */
const MUSIC_SIGNAL = [
  // 曲风 / 流派
  /曲风|流派|风格|genre|jazz|j-pop|jpop|rock|metal|electronic|ambient|trap|lo-?fi|民谣|摇滚|爵士|电子|古典|说唱|嘻哈|朋克|后摇|City\s*Pop/i,
  // 乐器 / 编曲
  /吉他|钢琴|鼓|贝斯|弦乐|管乐|合成器|编曲|配器|伴奏|前奏|间奏|solo|bass|drum|piano|guitar|synth/i,
  // 节奏 / 速度 / 结构
  /节奏|鼓点|律动|速度|快歌|慢歌|bpm|节拍|副歌|主歌|高潮|转调|build\s*up|drop/i,
  // 人声特征
  /嗓音|声线|转音|颤音|假声|气声|高音|低音|rap|说唱腔|和声|唱功|vocal/i,
  // 听感 / 氛围
  /氛围|空灵|律动感|洗脑|上头|抓耳|入耳|治愈|压抑|阴郁|躁动|舒缓|轻快|沉重|层次|质感|混音|音色/i,
  // 制作。排除「翻唱」「原版」「采样」这类：它们常出现在
  // 「为什么搜这首第一项都是翻唱」这种与听感无关的抱怨里，实测误伤率高。
  // remix 保留——「这个 remix 比原版带感」确实在评价编曲。
  /制作|混音|母带|录音室|现场版|编曲人|制作人|remix/i,
];

/** 判断一批评论里是否存在音乐相关的实词 */
export function hasMusicSignal(comments: string[]): boolean {
  return comments.some((comment) => MUSIC_SIGNAL.some((pattern) => pattern.test(comment)));
}

/** 单源超时包装：超时不抛，返回 null 并让调用方记 warning */
async function withTimeout<T>(
  task: Promise<T>,
  ms: number,
  label: string,
): Promise<{ value: T | null; error: string | null }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const value = await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} 超时 ${ms}ms`)), ms);
      }),
    ]);
    return { value, error: null };
  } catch (error) {
    return { value: null, error: (error as Error).message || `${label} 失败` };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---------------- 网易云：热评 + 歌词 ----------------

interface NeteaseDatum {
  hotComments: string[];
  commentsScanned: number;
  lyric: { available: boolean; lineCount: number };
  resolvedTrackId?: string;
}

/**
 * 若曲目本身有网易云 ID 就直接用；
 * 否则按「歌名 + 歌手」搜索，取第一条作为匹配结果。
 */
async function resolveNeteaseTrackId(song: SongItem): Promise<string | null> {
  if (song.platform === 'netease' && song.platformTrackId) return song.platformTrackId;

  const adapter = getNetease();
  const found = await adapter.searchSong(song.title, song.artist);
  return found?.platformTrackId ?? null;
}

async function collectNetease(
  song: SongItem,
  timeoutMs: number,
): Promise<{ data: NeteaseDatum | null; warnings: string[] }> {
  const warnings: string[] = [];

  const idResult = await withTimeout(resolveNeteaseTrackId(song), timeoutMs, '网易云歌曲匹配');
  if (idResult.error) warnings.push(idResult.error);
  const trackId = idResult.value;
  if (!trackId) {
    if (!idResult.error) warnings.push('未能匹配到网易云曲目，跳过热评与歌词');
    return {
      data: { hotComments: [], commentsScanned: 0, lyric: { available: false, lineCount: 0 } },
      warnings,
    };
  }

  const adapter = getNetease();
  const [commentResult, lyricResult] = await Promise.all([
    withTimeout(adapter.getHotComments(trackId, 10), timeoutMs, '网易云热评'),
    withTimeout(adapter.getLyricInfo(trackId), timeoutMs, '网易云歌词'),
  ]);

  if (commentResult.error) warnings.push(commentResult.error);
  if (lyricResult.error) warnings.push(lyricResult.error);

  const rawComments = commentResult.value?.comments ?? [];
  const hotComments = rawComments.filter(isUsefulComment).slice(0, 10);

  return {
    data: {
      hotComments,
      commentsScanned: rawComments.length,
      lyric: lyricResult.value ?? { available: false, lineCount: 0 },
      resolvedTrackId: trackId,
    },
    warnings,
  };
}

// ---------------- Last.fm ----------------

interface LastfmDatum {
  tags: string[];
  match?: string;
}

/**
 * Last.fm 有两条路径：
 * 1. track.getTopTags —— 曲目级别的标签，最准，但冷门曲常为空
 * 2. artist.getTopTags —— 退而求其次用艺人标签
 * 先试曲目，没有标签再试艺人。
 */
async function collectLastfm(
  song: SongItem,
  apiKey: string,
  timeoutMs: number,
): Promise<{ data: LastfmDatum | null; warnings: string[] }> {
  if (!apiKey.trim()) return { data: null, warnings: [] };

  const warnings: string[] = [];
  const base = 'https://ws.audioscrobbler.com/2.0/';

  const call = async (method: string, params: Record<string, string>) => {
    const url = new URL(base);
    url.searchParams.set('method', method);
    url.searchParams.set('api_key', apiKey.trim());
    url.searchParams.set('format', 'json');
    url.searchParams.set('autocorrect', '1');
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`Last.fm ${method} HTTP ${response.status}`);
    return (await response.json()) as any;
  };

  const toTags = (list: unknown): string[] =>
    Array.isArray(list)
      ? list
          .map((item: any) => (typeof item?.name === 'string' ? item.name.trim() : ''))
          .filter(Boolean)
      : [];

  // 1) 曲目标签
  const trackResult = await withTimeout(
    call('track.getTopTags', {
      track: song.title,
      artist: song.artist,
    }),
    timeoutMs,
    'Last.fm 曲目标签',
  );

  if (trackResult.error) {
    warnings.push(trackResult.error);
  } else {
    const payload = trackResult.value;
    // Last.fm 的「查不到」是返回 200 + error 字段，不是 HTTP 错误
    if (payload?.error) {
      warnings.push(`Last.fm: ${payload.message ?? payload.error}`);
    } else {
      const tags = toTags(payload?.toptags?.tag).slice(0, 5);
      const match = payload?.name ? `${payload.name} · ${payload.artist?.name ?? song.artist}` : undefined;
      if (tags.length > 0) return { data: { tags, match }, warnings };
    }
  }

  // 2) 艺人标签兜底
  const artistResult = await withTimeout(
    call('artist.getTopTags', { artist: song.artist }),
    timeoutMs,
    'Last.fm 艺人标签',
  );

  if (artistResult.error) {
    warnings.push(artistResult.error);
  } else if (artistResult.value?.error) {
    warnings.push(`Last.fm: ${artistResult.value.message ?? artistResult.value.error}`);
  } else {
    const tags = toTags(artistResult.value?.toptags?.tag).slice(0, 5);
    if (tags.length > 0) {
      return { data: { tags, match: artistResult.value?.name ?? song.artist }, warnings };
    }
  }

  return { data: null, warnings };
}

// ---------------- 联网搜索 ----------------

interface SearchDatum {
  snippets: Array<{ title: string; snippet: string; url?: string }>;
}

async function collectSearch(
  song: SongItem,
  settings: Settings['review'],
  timeoutMs: number,
): Promise<{ data: SearchDatum | null; warnings: string[] }> {
  const provider = settings.searchProvider;
  const apiKey = settings.searchApiKey.trim();
  // 未配置时给一条 warning，而不是静默返回。
  // 否则用户只会看到「证据源: netease」，不知道为什么没搜——
  // 而搜索兜底恰恰是冷门曲目唯一的出路。
  if (provider === 'none' || !apiKey) {
    return {
      data: null,
      warnings: ['热评无曲风信息，但未配置搜索服务商，已跳过联网搜索兜底'],
    };
  }

  const query = `${song.title} ${song.artist} 曲风 风格 听感`;
  const warnings: string[] = [];

  const run = async (): Promise<SearchDatum> => {
    if (provider === 'tavily') {
      const response = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: apiKey,
          query,
          max_results: 3,
          search_depth: 'basic',
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error(`Tavily HTTP ${response.status}`);
      const json = (await response.json()) as any;
      const results = Array.isArray(json?.results) ? json.results : [];
      return {
        snippets: results.slice(0, 3).map((r: any) => ({
          title: String(r.title ?? ''),
          snippet: String(r.content ?? '').slice(0, 400),
          url: typeof r.url === 'string' ? r.url : undefined,
        })),
      };
    }

    // Serper
    const response = await fetch('https://google.serper.dev/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': apiKey,
      },
      body: JSON.stringify({ q: query, num: 3 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`Serper HTTP ${response.status}`);
    const json = (await response.json()) as any;
    const results = Array.isArray(json?.organic) ? json.organic : [];
    return {
      snippets: results.slice(0, 3).map((r: any) => ({
        title: String(r.title ?? ''),
        snippet: String(r.snippet ?? '').slice(0, 400),
        url: typeof r.link === 'string' ? r.link : undefined,
      })),
    };
  };

  const result = await withTimeout(run(), timeoutMs, `${provider} 搜索`);
  if (result.error) return { data: null, warnings: [result.error] };
  if (!result.value || result.value.snippets.length === 0) return { data: null, warnings };
  return { data: result.value, warnings };
}

// ---------------- 汇总 ----------------

export interface CollectResult {
  evidence: ReviewEvidence;
  /** 是否有任何有效外部信息；没有的话不必浪费一次 LLM 调用 */
  hasSignal: boolean;
}

/**
 * 采集一首歌的外部情报。
 *
 * 流程：
 * 1. 网易云（热评 + 歌词）与 Last.fm 并发抓
 * 2. 两者都没有有效信息时，才触发联网搜索兜底
 * 3. 汇总成一份可展示的证据快照
 */
export async function collectEvidence(
  song: SongItem,
  settings: Settings,
): Promise<CollectResult> {
  const timeoutMs = Math.max(2000, settings.review.timeoutMs || 8000);
  const warnings: string[] = [];
  const sourcesUsed: ReviewEvidence['sourcesUsed'] = [];

  const [netease, lastfm] = await Promise.all([
    collectNetease(song, timeoutMs).catch((error) => ({
      data: null,
      warnings: [`网易云采集失败：${(error as Error).message}`],
    })),
    collectLastfm(song, settings.review.lastfmApiKey, timeoutMs).catch((error) => ({
      data: null,
      warnings: [`Last.fm 采集失败：${(error as Error).message}`],
    })),
  ]);

  warnings.push(...netease.warnings, ...lastfm.warnings);

  const hotComments = netease.data?.hotComments ?? [];
  const lyric = netease.data?.lyric ?? { available: false, lineCount: 0 };
  const lastfmTags = lastfm.data?.tags ?? [];

  if (hotComments.length > 0 || lyric.available) sourcesUsed.push('netease');
  if (lastfmTags.length > 0) sourcesUsed.push('lastfm');

  // 兜底：只有前两个源都拿不到**有效信息**时才搜。
  //
  // 注意这里判断的是「有效信息」而不是「有数据」。曾经的写法是
  // `hotComments.length > 0 || lastfmTags.length > 0 || lyric.available`，
  // 结果只要有一首歌有热评（哪怕 10 条全是「好听」「打卡」）或有歌词
  // （歌词本身不含曲风信息），搜索就永远不触发——而那恰恰是最需要
  // 外部信息的冷门曲目。实测 103 首复核后仍为 low 的曲目，全部因为
  // 这个判断拿到了「无音乐信息的热评」而跳过了搜索兜底。
  //
  // 现在的口径：
  // - 歌词不算有效信息（只能证明「有填词」，推不出曲风/节奏）
  // - 热评要含音乐实词才算（见 hasMusicSignal）
  let searchSnippets: ReviewEvidence['searchSnippets'] = [];
  const hasPrimarySignal = hasMusicSignal(hotComments) || lastfmTags.length > 0;
  if (!hasPrimarySignal) {
    const search = await collectSearch(song, settings.review, timeoutMs).catch((error) => ({
      data: null,
      warnings: [`搜索采集失败：${(error as Error).message}`],
    }));
    warnings.push(...search.warnings);
    if (search.data) {
      searchSnippets = search.data.snippets;
      sourcesUsed.push('search');
    }
  }

  const evidence: ReviewEvidence = {
    fetchedAt: new Date().toISOString(),
    hotComments,
    commentsScanned: netease.data?.commentsScanned ?? 0,
    lyric,
    lastfmTags,
    lastfmMatch: lastfm.data?.match,
    searchSnippets,
    sourcesUsed,
    warnings,
  };

  if (song.acousticId) {
    try { evidence.acoustics = song.acoustics?.id === song.acousticId && Date.now() - Date.parse(song.acoustics.fetchedAt) < 7 * 86400_000 ? song.acoustics : await acousticMetadata(song); }
    catch (error) { evidence.warnings.push(`声学数据采集失败：${(error as Error).message}`); }
  }

  const hasSignal =
    Boolean(evidence.acoustics) ||
    hasMusicSignal(hotComments) ||
    lastfmTags.length > 0 ||
    searchSnippets.length > 0;

  return { evidence, hasSignal };
}

/** 把证据拼成给 LLM 的纯文本块，控制长度避免撑爆上下文 */
export function formatEvidence(evidence: ReviewEvidence): string {
  const parts: string[] = [];
  if (evidence.acoustics) parts.push(`【已核对版本的声学数据】${JSON.stringify(evidence.acoustics)}。BPM 可能有倍速/半速差异；energy 为 0–1 量表，需结合个人样本校准到 1–5。首版年份来自 MusicBrainz，仅为发行资料。`);

  if (evidence.lyric.available) {
    parts.push(`【歌词】有歌词（约 ${evidence.lyric.lineCount} 行），说明这是一首有正式填词的作品。`);
  } else if (evidence.sourcesUsed.includes('netease')) {
    parts.push('【歌词】未取得歌词；不能据此推断为纯器乐作品。');
  }

  if (evidence.hotComments.length > 0) {
    parts.push(
      `【网易云热评摘录】（已过滤打卡/个人故事等噪音，原扫描 ${evidence.commentsScanned} 条）\n` +
        evidence.hotComments.map((c, i) => `${i + 1}. ${c.slice(0, 120)}`).join('\n'),
    );
  }

  if (evidence.lastfmTags.length > 0) {
    const match = evidence.lastfmMatch ? `（匹配：${evidence.lastfmMatch}）` : '';
    parts.push(`【Last.fm 标签】${evidence.lastfmTags.join(' / ')}${match}`);
  }

  if (evidence.searchSnippets.length > 0) {
    parts.push(
      '【联网搜索摘要】\n' +
        evidence.searchSnippets
          .map((s, i) => `${i + 1}. ${s.title}：${s.snippet.slice(0, 200)}`)
          .join('\n'),
    );
  }

  return parts.join('\n\n');
}
