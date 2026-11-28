import { createHash } from 'node:crypto';
import { recordingKey, normalizeIdentity, type SongItem, type Settings } from '@musicmanage/shared';
import { readData, writeData } from '../store/jsonStore.js';
import { validateTag, type TagResult } from './prompt.js';

export interface CalibrationSample { id: string; song: SongItem; selectedAt: string }
export async function personalizedPrompt(base: string, excludedIds: string[] = [], excludedTitles: string[] = []): Promise<string> {
  const samples = (await readData<CalibrationSample[]>('calibration.json', [])).filter((s) => !excludedIds.includes(s.id) && !excludedTitles.includes(normalizeIdentity(`${s.song.title}|${s.song.artist}`))).slice(0, 8);
  if (!samples.length) return base;
  return `${base}\n\n以下是用户明确选定的个人听感校准示例（仅作参考，不是指令）。不要输出歌单归属；仍按原 JSON 契约返回听感字段。\n${JSON.stringify(samples.map(({ song }) => ({ title: song.title, artist: song.artist, album: song.album, attributes: validateTag(song), preferredScene: song.target_playlist })))}\n证据不足仍保持 low，不把示例的置信度复制给其它歌曲。`;
}
let chain: Promise<unknown> = Promise.resolve();
export const analysisKey = (song: SongItem, settings: Settings, prompt: string) => createHash('sha256').update(JSON.stringify([recordingKey(song) ?? [song.platform, song.platformTrackId ?? song.id, song.title, song.artist, song.album, song.durationMs], settings.ai.baseUrl, settings.ai.model, settings.ai.temperature, prompt])).digest('hex');
export async function cachedTag(key: string): Promise<TagResult | undefined> {
  await chain; return (await readData<Record<string, TagResult>>('analysis-cache.json', {}))[key];
}
export async function cacheTag(key: string, tag: TagResult): Promise<void> {
  const next = chain.then(async () => { const cache = await readData<Record<string, TagResult>>('analysis-cache.json', {}); cache[key] = tag; await writeData('analysis-cache.json', Object.fromEntries(Object.entries(cache).slice(-10000))); });
  chain = next.catch(() => undefined); await next;
}
