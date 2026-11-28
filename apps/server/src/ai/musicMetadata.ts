import { normalizeIdentity, type SongItem } from '@musicmanage/shared';
import { getNetease } from '../adapters/index.js';

export function sameRecording(song: SongItem, candidate: { title: string; artists: string[]; album?: string; durationMs?: number }) {
  return normalizeIdentity(song.title) === normalizeIdentity(candidate.title) && candidate.artists.some((a) => normalizeIdentity(a) === normalizeIdentity(song.artist))
    && (!song.album || !candidate.album || normalizeIdentity(song.album) === normalizeIdentity(candidate.album))
    && (!song.durationMs || !candidate.durationMs || Math.abs(song.durationMs - candidate.durationMs) <= 3000);
}
export async function externalJson(url: string): Promise<any> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(url, { headers: { 'User-Agent': 'Songline/0.1 (https://github.com/lumeng-Agt/musicmanage)', Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if ((response.status === 429 || response.status === 503) && attempt === 0) {
      const retry = Number(response.headers.get('Retry-After') ?? 1);
      if (!Number.isFinite(retry) || retry > 10) throw new Error(`数据源限流（HTTP ${response.status}），请稍后重试`);
      await new Promise((r) => setTimeout(r, Math.max(1000, retry * 1000))); continue;
    }
    if (!response.ok) throw new Error(`数据源 HTTP ${response.status}`);
    return response.json();
  }
}
export function safePreviewUrl(value: string): string | null {
  try { const url = new URL(value); const host = url.hostname;
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (!['music.126.net', 'music.163.com', 'mzstatic.com', 'itunes.apple.com'].some((h) => host === h || host.endsWith(`.${h}`))) return null;
    url.protocol = 'https:'; return url.toString();
  } catch { return null; }
}
export async function preview(song: SongItem): Promise<{ url: string | null; source?: string; message?: string; seconds: number }> {
  if (song.platform === 'netease' && song.platformTrackId) {
    try { const url = await getNetease().getPreview(song.platformTrackId); if (url && safePreviewUrl(url)) return { url: safePreviewUrl(url), source: '网易云音乐', seconds: 30 }; } catch { /* fall back to public preview */ }
  }
  const params = new URLSearchParams({ term: `${song.title} ${song.artist}`, entity: 'song', limit: '15' });
  const data = await externalJson(`https://itunes.apple.com/search?${params}`);
  const matches = (Array.isArray(data.results) ? data.results : []).filter((row: any) => sameRecording(song, { title: row.trackName ?? '', artists: [row.artistName ?? ''], album: row.collectionName, durationMs: row.trackTimeMillis }) && safePreviewUrl(row.previewUrl ?? ''));
  const urls = [...new Set(matches.map((row: any) => safePreviewUrl(row.previewUrl)))];
  return urls.length === 1 ? { url: urls[0] as string, source: 'Apple iTunes 公开预览', seconds: 30 } : { url: null, seconds: 30, message: matches.length ? '有多个预览版本，请到平台核对' : '未找到匹配的可用预览，可跳转平台试听' };
}
let musicBrainzQueue: Promise<unknown> = Promise.resolve();
export async function acousticMetadata(song: SongItem): Promise<SongItem['acoustics']> {
  if (!song.acousticId || !/^(?:[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}|[a-zA-Z\d]{22})$/.test(song.acousticId)) throw new Error('请先填写已核对的 ReccoBeats 或 Spotify 曲目 ID');
  const base = `https://api.reccobeats.com/v1/track/${encodeURIComponent(song.acousticId)}`;
  const raw = await externalJson(base); const row = raw.content?.[0] ?? raw;
  if (!sameRecording(song, { title: row.trackTitle ?? row.trackName ?? row.name ?? '', artists: (row.artists ?? []).map((a: any) => a.name ?? a.artistName ?? ''), album: row.album?.name, durationMs: row.durationMs })) throw new Error('声学曲目的歌名、艺人或版本与当前曲目不符，未应用');
  const body = await externalJson(`${base}/audio-features`); const features = body.content?.[0] ?? body;
  const number = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined;
  const result: NonNullable<SongItem['acoustics']> = { source: 'reccobeats', id: song.acousticId, fetchedAt: new Date().toISOString(), bpm: number(features.tempo, 20, 400), energy: number(features.energy, 0, 1), valence: number(features.valence, 0, 1) };
  if (result.bpm === undefined && result.energy === undefined && result.valence === undefined) throw new Error('该版本没有可用声学字段');
  // MusicBrainz contributes release chronology only. Requests are serialized at <=1/second.
  const yearLookup = musicBrainzQueue.then(async () => {
    try {
      const escaped = (v: string) => v.replace(/[\\"]/g, ' ');
      const query = new URLSearchParams({ query: `recording:"${escaped(song.title)}" AND artist:"${escaped(song.artist)}"`, fmt: 'json', limit: '5' });
      const mb = await externalJson(`https://musicbrainz.org/ws/2/recording/?${query}`);
      const years = (mb.recordings ?? []).filter((r: any) => sameRecording(song, { title: r.title ?? '', artists: (r['artist-credit'] ?? []).map((a: any) => a.name ?? a.artist?.name ?? ''), durationMs: r.length })).map((r: any) => Number(String(r['first-release-date'] ?? '').slice(0, 4))).filter((n: number) => n >= 1850 && n <= new Date().getFullYear());
      if (years.length) result.firstReleaseYear = Math.min(...years);
    } catch { /* chronology is optional, acoustic measurements are still usable */ }
    finally { await new Promise((r) => setTimeout(r, 1000)); }
  });
  musicBrainzQueue = yearLookup.catch(() => undefined); await yearLookup;
  return result;
}
