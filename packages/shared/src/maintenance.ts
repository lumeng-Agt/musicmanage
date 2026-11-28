import type { Settings, SongItem } from './types.js';
export const DEFAULT_PREFERENCES: NonNullable<Settings['preferences']> = { allowLowVocals: false, focusMaxEnergy: 2, hypeMinEnergy: 4, reviewConcurrency: 1, inputPrice: 0, outputPrice: 0, secondsPerSong: 8 };
export const normalizeIdentity = (value: string) => value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
/** A classification is complete only for the same platform, account and scene. */
export function isSyncedToScene(song: SongItem, accountId?: string): boolean {
  return Boolean(song.target_playlist && song.syncReceipts?.some((r) => r.platform === song.platform && r.scene === song.target_playlist && (!accountId || r.accountId === accountId)));
}
/** Same title is only a candidate. Album/version/duration must agree before sharing an analysis. */
export function recordingKey(song: SongItem): string | null {
  if (song.separateRecording) return null;
  if (song.recordingGroup) return `confirmed:${song.recordingGroup}`;
  if (!song.album || !song.durationMs || !song.title || !song.artist) return null;
  return [song.title, song.artist, song.album, String(Math.round(song.durationMs / 1000))].map(normalizeIdentity).join('|');
}
export function identityCandidates(songs: SongItem[]) {
  const groups = new Map<string, SongItem[]>();
  for (const song of songs) { const key = `${normalizeIdentity(song.title)}|${normalizeIdentity(song.artist)}`; groups.set(key, [...(groups.get(key) ?? []), song]); }
  return [...groups.values()].filter((g) => new Set(g.map((s) => s.platform)).size > 1);
}
export function groupRecordings(songs: SongItem[]): SongItem[] {
  const groups = new Map<string, SongItem[]>();
  for (const song of songs) { const key = recordingKey(song) ?? `id:${song.id}`; groups.set(key, [...(groups.get(key) ?? []), song]); }
  return [...groups.values()].map((group) => ({ ...group[0], sources: group.map((s) => ({ platform: s.platform, platformTrackId: s.platformTrackId, localId: s.id })) }));
}
export function sortPlaylist<T extends Pick<SongItem, 'id' | 'energy' | 'bpm_feel' | 'language' | 'mood' | 'acoustics'>>(songs: T[], preset: 'original' | 'energy' | 'language' | 'arc'): T[] {
  if (preset === 'original') return [...songs];
  const score = (s: T) => (s.energy ?? 3) * 1000 + (s.acoustics?.bpm ?? ({ slow: 70, mid: 110, fast: 150 }[s.bpm_feel ?? 'mid']));
  const sorted = [...songs].sort((a, b) => (preset === 'language' ? (a.language ?? '').localeCompare(b.language ?? '') : 0) || score(a) - score(b) || a.id.localeCompare(b.id));
  if (preset !== 'arc') return sorted;
  return [...sorted.filter((_, i) => i % 2 === 0), ...sorted.filter((_, i) => i % 2 === 1).reverse()];
}
