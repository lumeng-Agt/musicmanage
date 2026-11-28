import type {
  ImportResult,
  LanguageTag,
  PlatformId,
  SongItem,
  TargetPlaylist,
} from './types.js';
import { mapScene } from './scenes.js';

export interface ParsedSong {
  title: string;
  artist: string;
  album?: string;
  platformTrackId?: string;
  durationMs?: number;
}

export interface ParseOptions {
  platform?: PlatformId;
  originPlaylistId?: string;
}

const SEPARATOR = /\s+[-–—]\s+|\s*[|｜]\s*|\s*,\s*(?=[^,]+$)|\s*—\s*/;

/** 从一行文本解析「歌名 - 歌手」，容忍多余空白、全角破折号与「歌手 - 歌名」误序不处理 */
export function parseLine(raw: string): ParsedSong | null {
  const line = raw.replace(/\uFEFF/g, '').trim();
  if (!line || line.startsWith('#')) return null;

  // 去掉行首序号：`1. `、`01、`、`- `
  const stripped = line.replace(/^\s*(?:\d{1,3}[.)、．]\s*|\d{1,3}\s+)/, '').trim();

  // 优先按「歌名 - 歌手」切分，取第一处制表符/破折号
  const tabSplit = stripped.split(/\t+/).map((s) => s.trim()).filter(Boolean);
  if (tabSplit.length >= 2) {
    return { title: tabSplit[0], artist: tabSplit[1], album: tabSplit[2] };
  }

  const parts = stripped.split(SEPARATOR);
  if (parts.length >= 2) {
    const title = parts[0].trim();
    const artist = parts.slice(1).join(' ').trim();
    if (title && artist) return { title, artist };
  }

  // 允许只有歌名
  if (stripped.length > 0) return { title: stripped, artist: '未知歌手' };
  return null;
}

export function parseText(input: string): { songs: ParsedSong[]; invalid: string[] } {
  const songs: ParsedSong[] = [];
  const invalid: string[] = [];
  const lines = input.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const parsed = parseLine(line);
    if (parsed) songs.push(parsed);
    else invalid.push(line.trim());
  }
  return { songs, invalid };
}

/** 极简 CSV 解析：支持双引号包裹、引号内逗号与换行 */
export function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (inQuotes) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      continue;
    }
    if (char === ',') {
      row.push(field);
      field = '';
      continue;
    }
    if (char === '\r') continue;
    if (char === '\n') {
      row.push(field);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      field = '';
      continue;
    }
    field += char;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

const HEADER_ALIASES: Record<string, keyof ParsedSong> = {
  歌名: 'title',
  歌曲: 'title',
  名称: 'title',
  title: 'title',
  name: 'title',
  歌手: 'artist',
  艺人: 'artist',
  作者: 'artist',
  artist: 'artist',
  singer: 'artist',
  专辑: 'album',
  album: 'album',
  id: 'platformTrackId',
  歌曲id: 'platformTrackId',
  trackid: 'platformTrackId',
  platformid: 'platformTrackId',
  时长: 'durationMs',
  duration: 'durationMs',
};

export function parseCsvSongs(input: string): { songs: ParsedSong[]; invalid: string[] } {
  const rows = parseCsv(input);
  if (rows.length === 0) return { songs: [], invalid: [] };

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const mapped = header.map((h) => HEADER_ALIASES[h]);
  const hasHeader = mapped.filter(Boolean).length >= 2;

  const songs: ParsedSong[] = [];
  const invalid: string[] = [];
  const body = hasHeader ? rows.slice(1) : rows;

  body.forEach((cells, index) => {
    if (hasHeader) {
      const song: Partial<ParsedSong> = {};
      mapped.forEach((key, i) => {
        if (!key) return;
        const value = (cells[i] ?? '').trim();
        if (!value) return;
        if (key === 'durationMs') {
          const num = Number(value);
          if (Number.isFinite(num)) song.durationMs = num;
          return;
        }
        song[key] = value as never;
      });
      if (song.title && song.artist) songs.push(song as ParsedSong);
      else invalid.push(`第 ${index + 2} 行数据不完整: ${cells.join(',')}`);
      return;
    }

    const line = cells.join(' - ');
    const parsed = parseLine(line);
    if (parsed) songs.push(parsed);
    else invalid.push(`第 ${index + 1} 行: ${line}`);
  });

  return { songs, invalid };
}

const KNOWN_FIELDS = new Set([
  'id',
  'title',
  'name',
  'songName',
  'artist',
  'artists',
  'singer',
  'album',
  'platformTrackId',
  'trackId',
  'durationMs',
  'energy',
  'vocal_density',
  'language',
  'bpm_feel',
  'mood',
  'sub_genre',
  'is_experimental',
  'confidence',
  'reason',
  'target_playlist',
  'status',
]);

function pickString(source: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number') return String(value);
  }
  return undefined;
}

/** 从 JSON 数组或 { songs: [...] } / { tracks: [...] } 中读取 */
export function parseJsonSongs(input: string): { songs: ParsedSong[]; invalid: string[] } {
  const invalid: string[] = [];
  let data: unknown;
  try {
    data = JSON.parse(input);
  } catch (error) {
    return { songs: [], invalid: [`JSON 解析失败: ${(error as Error).message}`] };
  }

  const list: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray((data as { songs?: unknown[] }).songs)
      ? (data as { songs: unknown[] }).songs
      : Array.isArray((data as { tracks?: unknown[] }).tracks)
        ? (data as { tracks: unknown[] }).tracks
        : [];

  if (list.length === 0) return { songs: [], invalid: ['未在 JSON 中找到歌曲数组'] };

  const songs: ParsedSong[] = [];
  list.forEach((item, index) => {
    if (!item || typeof item !== 'object') {
      invalid.push(`第 ${index + 1} 项不是对象`);
      return;
    }
    const record = item as Record<string, unknown>;
    const title = pickString(record, ['title', 'name', 'songName', 'song']);
    const artistRaw = record.artist ?? record.artists ?? record.singer;
    const artist = Array.isArray(artistRaw)
      ? artistRaw
          .map((a) => (typeof a === 'string' ? a : ((a as { name?: string })?.name ?? '')))
          .filter(Boolean)
          .join(' / ')
      : pickString(record, ['artist', 'artists', 'singer']);
    if (!title || !artist) {
      invalid.push(`第 ${index + 1} 项缺少歌名或歌手`);
      return;
    }
    songs.push({
      title,
      artist,
      album: pickString(record, ['album']),
      platformTrackId: pickString(record, ['platformTrackId', 'trackId', 'id']),
      durationMs: typeof record.durationMs === 'number' ? record.durationMs : undefined,
    });
  });

  return { songs, invalid };
}

/** 把解析出的歌曲补全为 SongItem（确定性规则兜底，不做任何 AI 调用） */
export function toSongItem(
  parsed: ParsedSong,
  options: ParseOptions = {},
  idFactory: () => string = defaultId,
): SongItem {
  const platform = options.platform ?? 'manual';
  const now = new Date().toISOString();
  const item: SongItem = {
    id: idFactory(),
    title: parsed.title,
    artist: parsed.artist,
    album: parsed.album,
    platform,
    platformTrackId: parsed.platformTrackId,
    durationMs: parsed.durationMs,
    status: 'pending',
    originPlaylistId: options.originPlaylistId,
    importedAt: now,
    analysisSource: 'manual',
  };

  // 导入阶段只做「无损的确定性补全」：有 ID 才标记可同步，听感字段留给 Phase 2。
  if (item.platformTrackId) item.tagged = true;
  return item;
}

let counter = 0;
export function defaultId(): string {
  counter += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `song_${Date.now().toString(36)}_${counter.toString(36)}_${rand}`;
}

export function dedupeKey(song: Pick<SongItem, 'platform' | 'platformTrackId' | 'title' | 'artist'>): string {
  if (song.platformTrackId) return `${song.platform}:id:${song.platformTrackId}`;
  return `${song.platform}:sig:${song.title.trim().toLowerCase()}|${song.artist.trim().toLowerCase()}`;
}

/** 统一导入入口：按内容嗅探格式（JSON / CSV / 纯文本） */
export function importSongs(
  raw: string,
  format: 'auto' | 'text' | 'csv' | 'json',
  options: ParseOptions = {},
): ImportResult {
  const trimmed = raw.trim();
  let parsed: { songs: ParsedSong[]; invalid: string[] };

  const detected =
    format === 'auto'
      ? trimmed.startsWith('[') || trimmed.startsWith('{')
        ? 'json'
        : /(^|\n)[^\n]*,[^\n]*\n/.test(trimmed) &&
            /歌名|title|歌手|artist/i.test(trimmed.split(/\r?\n/)[0] ?? '')
          ? 'csv'
          : 'text'
      : format;

  switch (detected) {
    case 'json':
      parsed = parseJsonSongs(trimmed);
      break;
    case 'csv':
      parsed = parseCsvSongs(trimmed);
      break;
    default:
      parsed = parseText(trimmed);
      break;
  }

  const platform = options.platform ?? 'manual';
  const added = parsed.songs.map((song) => toSongItem(song, { ...options, platform }));
  return { added, duplicates: 0, invalidLines: parsed.invalid };
}

export function exportToText(songs: SongItem[]): string {
  return songs.map((s) => `${s.title} - ${s.artist}`).join('\n');
}

export function exportToCsv(songs: SongItem[]): string {
  const header = ['歌名', '歌手', '专辑', '平台', '歌曲ID', '能量', '人声', '语种', '场景', '置信度'];
  const rows = songs.map((s) => [
    s.title,
    s.artist,
    s.album ?? '',
    s.platform,
    s.platformTrackId ?? '',
    s.energy != null ? String(s.energy) : '',
    s.vocal_density ?? '',
    s.language ?? '',
    s.target_playlist ?? '',
    s.confidence ?? '',
  ]);
  const escape = (value: string) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  return [header, ...rows].map((row) => row.map(escape).join(',')).join('\r\n');
}

export function exportToJson(songs: SongItem[]): string {
  return JSON.stringify(
    songs.map((s) => ({
      title: s.title,
      artist: s.artist,
      album: s.album,
      platform: s.platform,
      platformTrackId: s.platformTrackId,
      energy: s.energy,
      vocal_density: s.vocal_density,
      language: s.language,
      bpm_feel: s.bpm_feel,
      mood: s.mood,
      sub_genre: s.sub_genre,
      is_experimental: s.is_experimental,
      confidence: s.confidence,
      reason: s.reason,
      target_playlist: s.target_playlist,
      status: s.status,
    })),
    null,
    2,
  );
}

/** 供 Mock 种子数据与测试复用：根据听感标签推导场景 */
export function deriveTarget(partial: {
  is_experimental?: boolean;
  vocal_density?: SongItem['vocal_density'];
  energy?: SongItem['energy'];
}): TargetPlaylist {
  return mapScene(partial);
}

export const LANGUAGE_FALLBACK: LanguageTag = 'other';
export { KNOWN_FIELDS };
