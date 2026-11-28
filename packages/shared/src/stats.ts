import type { EnergyLevel, ParseStatus, SongItem, TargetPlaylist } from './types.js';
import { isMappable, mapScene } from './scenes.js';

/**
 * 统计：看板卡片与健康度指标都从这里出，保证前后端同一口径。
 */
export interface SceneBucket {
  id: TargetPlaylist;
  total: number;
  tagged: number;
  /** 0-5 平均能量，用于卡片上的能量条 */
  avgEnergy: number;
  lowConfidence: number;
  needsReview: number;
  instrumentals: number;
}

export interface LibraryStats {
  total: number;
  tagged: number;
  pending: number;
  lowConfidence: number;
  needsReview: number;
  buckets: SceneBucket[];
  energyDistribution: Array<{ energy: EnergyLevel; count: number }>;
  languageDistribution: Array<{ id: string; count: number }>;
  platformDistribution: Array<{ id: string; count: number }>;
  syncReady: number;
  missingId: number;
}

const ENERGY_LEVELS: EnergyLevel[] = [1, 2, 3, 4, 5];

function countBy<T extends string>(items: T[]): Array<{ id: string; count: number }> {
  const map = new Map<string, number>();
  for (const item of items) map.set(item, (map.get(item) ?? 0) + 1);
  return [...map.entries()]
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2));
}

export function computeStats(songs: SongItem[]): LibraryStats {
  const energies = songs.map((s) => s.energy).filter((e): e is EnergyLevel => typeof e === 'number');

  const buckets = (['focus', 'midnight', 'daily', 'hype', 'quirky'] as TargetPlaylist[]).map((id) => {
    const rows = songs.filter((s) => s.target_playlist === id);
    return {
      id,
      total: rows.length,
      tagged: rows.filter((s) => s.status === 'done').length,
      avgEnergy: average(rows.map((s) => s.energy).filter((e): e is EnergyLevel => typeof e === 'number')),
      lowConfidence: rows.filter((s) => s.confidence === 'low').length,
      needsReview: rows.filter((s) => !s.humanReviewed && (s.confidence === 'low' || s.status === 'error')).length,
      instrumentals: rows.filter((s) => s.vocal_density === 'none').length,
    };
  });

  return {
    total: songs.length,
    tagged: songs.filter((s) => s.status === 'done').length,
    pending: songs.filter((s) => s.status === 'pending' || s.status === 'processing').length,
    lowConfidence: songs.filter((s) => s.confidence === 'low').length,
    needsReview: songs.filter((s) => !s.humanReviewed && (s.confidence === 'low' || s.status === 'error')).length,
    buckets,
    energyDistribution: ENERGY_LEVELS.map((energy) => ({
      energy,
      count: energies.filter((e) => e === energy).length,
    })),
    languageDistribution: countBy(songs.map((s) => s.language ?? 'unset')),
    platformDistribution: countBy(songs.map((s) => s.platform)),
    syncReady: songs.filter((s) => Boolean(s.platformTrackId)).length,
    missingId: songs.filter((s) => !s.platformTrackId).length,
  };
}

/** 歌曲的展示态：优先用已确定的归类，否则用规则现算一遍 */
export function resolveScene(song: SongItem): TargetPlaylist | undefined {
  if (song.target_playlist) return song.target_playlist;
  if (isMappable(song) || song.is_experimental === true) return mapScene(song);
  return undefined;
}

export interface LibraryFilters {
  search: string;
  scenes: TargetPlaylist[];
  confidences: Array<'high' | 'medium' | 'low'>;
  languages: string[];
  energies: EnergyLevel[];
  platforms: string[];
  statuses: ParseStatus[];
  onlyLowConfidence: boolean;
  onlyNeedsReview?: boolean;
  pullBatchId?: string;
  personalTag?: string;
}

export const EMPTY_FILTERS: LibraryFilters = {
  search: '',
  scenes: [],
  confidences: [],
  languages: [],
  energies: [],
  platforms: [],
  statuses: [],
  onlyLowConfidence: false,
};

export type SortKey = 'title' | 'artist' | 'energy' | 'scene' | 'confidence' | 'recent';

export interface FilterOptions {
  filters?: Partial<LibraryFilters>;
  sort?: SortKey;
  direction?: 'asc' | 'desc';
}

const CONFIDENCE_RANK = { high: 0, medium: 1, low: 2 } as const;
const SCENE_RANK: Record<TargetPlaylist, number> = {
  focus: 0,
  midnight: 1,
  daily: 2,
  hype: 3,
  quirky: 4,
};

function matchesSearch(song: SongItem, needle: string): boolean {
  if (!needle) return true;
  const haystack = [song.title, song.artist, song.album, song.sub_genre, ...(song.mood ?? []), ...(song.personalTags ?? [])]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(needle);
}

/** 纯函数过滤 + 排序，服务端与客户端共用，避免「看板看到的」和「导出的」不一致 */
export function filterSongs(songs: SongItem[], options: FilterOptions = {}): SongItem[] {
  const f: LibraryFilters = { ...EMPTY_FILTERS, ...options.filters };
  const needle = f.search.trim().toLowerCase();

  const filtered = songs.filter((song) => {
    if (!matchesSearch(song, needle)) return false;
    if (f.pullBatchId && song.pullBatchId !== f.pullBatchId) return false;
    const scene = resolveScene(song);
    if (f.scenes.length > 0 && (!scene || !f.scenes.includes(scene))) return false;
    if (f.onlyLowConfidence && song.confidence !== 'low') return false;
    if (f.onlyNeedsReview && (song.humanReviewed || (song.confidence !== 'low' && song.status !== 'error'))) return false;
    if (f.personalTag && !song.personalTags?.includes(f.personalTag)) return false;
    if (f.confidences.length > 0 && (!song.confidence || !f.confidences.includes(song.confidence)))
      return false;
    if (f.languages.length > 0 && (!song.language || !f.languages.includes(song.language)))
      return false;
    if (f.energies.length > 0 && (!song.energy || !f.energies.includes(song.energy))) return false;
    if (f.platforms.length > 0 && !f.platforms.includes(song.platform) && !song.sources?.some((s) => f.platforms.includes(s.platform))) return false;
    if (f.statuses.length > 0 && !f.statuses.includes(song.status)) return false;
    return true;
  });

  const sort = options.sort ?? 'recent';
  const dir = options.direction === 'desc' ? -1 : 1;
  const sorted = [...filtered].sort((a, b) => {
    switch (sort) {
      case 'title':
        return a.title.localeCompare(b.title, 'zh-Hans-CN') * dir;
      case 'artist':
        return a.artist.localeCompare(b.artist, 'zh-Hans-CN') * dir;
      case 'energy':
        return ((a.energy ?? 99) - (b.energy ?? 99)) * dir;
      case 'scene': {
        const sa = resolveScene(a);
        const sb = resolveScene(b);
        return ((sa ? SCENE_RANK[sa] : 99) - (sb ? SCENE_RANK[sb] : 99)) * dir;
      }
      case 'confidence':
        return (
          ((a.confidence ? CONFIDENCE_RANK[a.confidence] : 9) -
            (b.confidence ? CONFIDENCE_RANK[b.confidence] : 9)) *
          dir
        );
      case 'recent':
      default: {
        const ta = a.importedAt ?? a.analyzedAt ?? '';
        const tb = b.importedAt ?? b.analyzedAt ?? '';
        return (ta < tb ? 1 : ta > tb ? -1 : 0) * dir;
      }
    }
  });

  return sorted;
}

export function countActiveFilters(filters: LibraryFilters): number {
  let n = 0;
  if (filters.search.trim()) n += 1;
  n += filters.scenes.length;
  n += filters.confidences.length;
  n += filters.languages.length;
  n += filters.energies.length;
  n += filters.platforms.length;
  n += filters.statuses.length;
  if (filters.onlyLowConfidence) n += 1;
  return n;
}
