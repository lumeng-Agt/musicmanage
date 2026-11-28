import type { FastifyInstance } from 'fastify';
import type { PlatformPlaylist, SongItem } from '@musicmanage/shared';
import { getAdapter } from './adapters/index.js';
import { library } from './lib/libraryService.js';
import { readData, writeData } from './store/jsonStore.js';
import { journal } from './jobs/journal.js';

interface Catalog { platform: 'netease' | 'qq'; accountId: string; fetchedAt: string; playlists: PlatformPlaylist[]; tracks: Record<string, SongItem[]> }
let restoreQueue: Promise<unknown> = Promise.resolve();
function enqueueCatalog<T>(work: () => Promise<T>): Promise<T> {
  const result = restoreQueue.then(work); restoreQueue = result.catch(() => undefined); return result;
}
export async function registerPlaylistRoutes(app: FastifyInstance, resolve = getAdapter) {
  const account = async (platform: 'netease' | 'qq') => {
    const adapter = resolve(platform); const status = await adapter.checkLoginStatus();
    if (!status.loggedIn || !status.userId) throw new Error('请先登录音乐账号，再还原账号歌单');
    return { adapter, accountId: status.userId, key: `${platform}:${status.userId}` };
  };
  app.get<{ Params: { platform: 'netease' | 'qq' } }>('/api/platforms/:platform/playlist-library', async (request) => {
    const { key } = await account(request.params.platform);
    const catalog = (await readData<Record<string, Catalog>>('playlist-library.json', {}))[key];
    return { ok: true, data: catalog ? { ...catalog, tracks: undefined } : null };
  });
  app.post<{ Params: { platform: 'netease' | 'qq' } }>('/api/platforms/:platform/playlist-library/restore', async (request) => {
    const platform = request.params.platform;
    return enqueueCatalog(async () => {
      if ((await journal.list()).some((j) => j.state === 'running')) throw new Error('请先等待当前分析或同步任务结束，再刷新账号歌单');
      const { adapter, accountId, key } = await account(platform);
      const playlists = await adapter.getUserPlaylists();
      const tracks: Catalog['tracks'] = {}; const unique = new Map<string, SongItem>();
      for (const playlist of playlists) {
        tracks[playlist.id] = await adapter.getPlaylistTracks(playlist.id);
        for (const song of tracks[playlist.id]) unique.set(`${song.platform}:${song.platformTrackId ?? song.id}`, song);
      }
      // Publish one complete snapshot only after every playlist was read successfully.
      const catalog: Catalog = { platform, accountId, fetchedAt: new Date().toISOString(), playlists, tracks };
      const catalogs = await readData<Record<string, Catalog>>('playlist-library.json', {});
      await library.replaceFromPlatform([...unique.values()], playlists);
      await writeData('playlist-library.json', { ...catalogs, [key]: catalog });
      return { ok: true, data: { ...catalog, tracks: undefined } };
    });
  });
  app.get<{ Params: { platform: 'netease' | 'qq'; id: string } }>('/api/platforms/:platform/playlist-library/:id', async (request, reply) => {
    const { key } = await account(request.params.platform);
    const catalog = (await readData<Record<string, Catalog>>('playlist-library.json', {}))[key];
    const playlist = catalog?.playlists.find((p) => p.id === request.params.id);
    if (!playlist) return reply.code(404).send({ message: '请先还原账号歌单，再选择要查看的歌单' });
    const local = new Map((await library.songs()).map((s) => [`${s.platform}:${s.platformTrackId ?? s.id}`, s]));
    const songs = catalog.tracks[playlist.id].map((s) => ({ ...s, ...local.get(`${s.platform}:${s.platformTrackId ?? s.id}`) }));
    return { ok: true, data: { playlist, songs, fetchedAt: catalog.fetchedAt } };
  });
  app.post<{ Params: { platform: 'netease' | 'qq'; id: string } }>('/api/platforms/:platform/playlist-library/:id/refresh', async (request, reply) => {
    return enqueueCatalog(async () => {
    const { adapter, key } = await account(request.params.platform);
    const catalogs = await readData<Record<string, Catalog>>('playlist-library.json', {});
    const catalog = catalogs[key]; const playlist = catalog?.playlists.find((p) => p.id === request.params.id);
    if (!playlist) return reply.code(404).send({ message: '歌单快照不存在，请刷新账号歌单' });
    const songs = await adapter.getPlaylistTracks(playlist.id);
    const updated = { ...playlist, trackCount: songs.length };
    await writeData('playlist-library.json', { ...catalogs, [key]: { ...catalog, playlists: catalog.playlists.map((p) => p.id === playlist.id ? updated : p), tracks: { ...catalog.tracks, [playlist.id]: songs } } });
    return { ok: true, data: { playlist: updated, songs, fetchedAt: new Date().toISOString() } };
    });
  });
}
