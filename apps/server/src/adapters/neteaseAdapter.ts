/**
 * 网易云音乐适配器。
 *
 * 铁律（不可妥协）：
 * - **不手写任何加密**。weapi / eapi 签名、扫码轮询全部由
 *   @neteasecloudmusicapienhanced/api 内部完成，本文件只调用它的公开方法。
 * - 不调用 playlist_delete / playlist_track_delete 等删除方法。
 *   本文件的 import 列表里就刻意没有它们，需要删除能力时也无从下手。
 * - Cookie 只存在本地磁盘（apps/server/data/netease-cookie.json）。
 *
 * 文档参考：该库每个 API 对应 module/<name>.js，签名见 package 内 interface.d.ts。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from '../store/jsonStore.js';
import type { PlatformPlaylist, SongItem } from '@musicmanage/shared';
import type {
  AddTracksResult,
  LoginQr,
  LoginState,
  MusicPlatformAdapter,
  QrStatus,
} from './types.js';

const COOKIE_FILE = join(DATA_DIR, 'netease-cookie.json');

/**
 * 只引入需要的方法。刻意不 import playlist_delete / playlist_track_delete ——
 * 这个白名单本身即是「不可删除」约束的一层实现。
 */
type NeteaseApi = {
  song_url_v1(params: Record<string, unknown>): Promise<any>;
  login_qr_key(params: Record<string, unknown>): Promise<any>;
  login_qr_create(params: Record<string, unknown>): Promise<any>;
  login_qr_check(params: Record<string, unknown>): Promise<any>;
  login_status(params: Record<string, unknown>): Promise<any>;
  user_account(params: Record<string, unknown>): Promise<any>;
  user_playlist(params: Record<string, unknown>): Promise<any>;
  playlist_detail(params: Record<string, unknown>): Promise<any>;
  playlist_track_all(params: Record<string, unknown>): Promise<any>;
  playlist_create(params: Record<string, unknown>): Promise<any>;
  playlist_track_add(params: Record<string, unknown>): Promise<any>;
  playlist_tracks(params: Record<string, unknown> & { op: 'add' }): Promise<any>;
  song_detail(params: Record<string, unknown>): Promise<any>;
  // Phase 2.5 只读情报接口：仅用于联网复核补充证据，不参与任何写操作
  cloudsearch(params: Record<string, unknown>): Promise<any>;
  comment_music(params: Record<string, unknown>): Promise<any>;
  lyric(params: Record<string, unknown>): Promise<any>;
};

interface StoredCookie {
  cookie: string;
  savedAt: string;
  nickname?: string;
  userId?: string;
}

function loadCookie(): string {
  try {
    if (!existsSync(COOKIE_FILE)) return '';
    const parsed = JSON.parse(readFileSync(COOKIE_FILE, 'utf-8')) as StoredCookie;
    return parsed.cookie ?? '';
  } catch {
    return '';
  }
}

function saveCookie(cookie: string, extra: { nickname?: string; userId?: string } = {}): void {
  if (!cookie) return;
  mkdirSync(DATA_DIR, { recursive: true });
  const payload: StoredCookie = {
    cookie,
    savedAt: new Date().toISOString(),
    ...extra,
  };
  writeFileSync(COOKIE_FILE, JSON.stringify(payload, null, 2), 'utf-8');
}

/** 把 Cookie 字符串转成 lib 需要的对象形式 */
function cookieToObject(cookie: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of cookie.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    result[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
  return result;
}

/**
 * 该库统一在外层包一层 { status, body, cookie }，
 * 业务数据在 body 里（body.data / body.code …）。
 * 这是实测确认的（v4.41.1），不是猜测。
 *
 * 导出是为了让单元测试直接测这份实现，而不是测一份复制品。
 */
export function unwrap<T = any>(resp: any): T {
  if (resp && typeof resp === 'object' && 'body' in resp) return resp.body as T;
  return resp as T;
}

/** 从响应的 cookie 字段取出登录凭证字符串（数组或字符串两种形态） */
export function cookieFromResponse(resp: any): string {
  const raw = resp?.cookie;
  if (Array.isArray(raw)) return raw.map((c) => String(c).split(';')[0]).join('; ');
  if (typeof raw === 'string') return raw;
  return '';
}

/**
 * 这个库在失败时**抛出的是普通对象而不是 Error**
 * （实测：{ status, body: { code, message, msg } }），
 * 直接取 .message 会得到 undefined，所以统一在这里归一化。
 */
export function describeError(error: unknown): string {
  if (!error) return '未知错误';
  if (typeof error === 'string') return error;
  if (error instanceof Error && error.message) return error.message;

  const obj = error as Record<string, any>;
  const body = obj.body ?? obj;
  const message =
    body?.message ?? body?.msg ?? body?.data?.message ?? obj.message ?? obj.msg ?? '';
  const code = body?.code ?? obj.status ?? obj.code;
  if (message) return code ? `${message}（code=${code}）` : String(message);
  if (code) return `接口返回 code=${code}`;
  try {
    return JSON.stringify(error).slice(0, 200);
  } catch {
    return '未知错误';
  }
}

/** 业务码是否代表成功：网易云成功码有 200 与 201 两种 */
export function isSuccessCode(code: unknown): boolean {
  return code === 200 || code === 201;
}

export class NeteaseAdapter implements MusicPlatformAdapter {
  async getPreview(trackId: string): Promise<string | null> {
    const data = unwrap<{ data?: Array<{ url?: string | null }> }>(await this.call('song_url_v1', { id: trackId, level: 'standard' }));
    return data.data?.[0]?.url ?? null;
  }
  readonly platform = 'netease' as const;
  readonly displayName = '网易云音乐';
  readonly implemented = true;
  readonly capabilities = {
    qrLogin: true,
    pullPlaylists: true,
    createPlaylist: true,
    addTracks: true,
  };

  private api: NeteaseApi | null = null;
  private cookie = loadCookie();
  /** 扫码轮询用的 key，登录成功后清空 */
  private qrKey: string | null = null;

  /**
   * 惰性加载：这个包是 CommonJS 且体积大，
   * 不在服务启动时就 require，避免影响冷启动与其他功能。
   */
  private async getApi(): Promise<NeteaseApi> {
    if (this.api) return this.api;
    const mod = (await import('@neteasecloudmusicapienhanced/api')) as unknown as {
      default?: NeteaseApi;
    } & NeteaseApi;
    this.api = (mod.default ?? mod) as NeteaseApi;
    return this.api;
  }

  private async call<T = any>(
    method: keyof NeteaseApi,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const api = await this.getApi();
    const fn = api[method] as ((p: Record<string, unknown>) => Promise<T>) | undefined;
    if (typeof fn !== 'function') {
      throw new Error(`网易云接口 ${String(method)} 不可用，请检查依赖版本`);
    }
    const cookie = this.cookie ? cookieToObject(this.cookie) : undefined;
    try {
      return await fn.call(api, { ...params, ...(cookie ? { cookie } : {}) });
    } catch (error) {
      throw new Error(`网易云 ${String(method)} 调用失败：${describeError(error)}`);
    }
  }

  // ---------------- 登录 ----------------

  async login(): Promise<LoginQr> {
    const keyResp = await this.call('login_qr_key');
    const key = unwrap<{ data?: { unikey?: string } }>(keyResp)?.data?.unikey;
    if (!key) throw new Error('获取二维码 key 失败');

    const qrResp = await this.call('login_qr_create', { key, qrimg: true });
    const qrBase64 = unwrap<{ data?: { qrimg?: string; qrurl?: string } }>(qrResp)?.data?.qrimg ?? '';
    if (!qrBase64) throw new Error('获取二维码图片失败');

    this.qrKey = key;
    return {
      qrBase64: qrBase64.replace(/^data:image\/\w+;base64,/, ''),
      key,
      expiresInSeconds: 300,
    };
  }

  /** 轮询扫码状态。800 = 过期，801 = 待扫，802 = 已扫待确认，803 = 成功 */
  async pollQr(): Promise<{ status: QrStatus; login?: LoginState }> {
    if (!this.qrKey) throw new Error('没有进行中的扫码登录');
    const raw = await this.call('login_qr_check', { key: this.qrKey });
    const resp = unwrap<{ code?: number; message?: string }>(raw);
    const newCookie = cookieFromResponse(raw);

    const code = resp?.code;
    if (code === 800) return { status: 'expired' };
    if (code === 801) return { status: 'waiting' };
    if (code === 802) return { status: 'scanned' };

    if (code === 803 && newCookie) {
      this.cookie = newCookie;
      this.qrKey = null;
      const state = await this.checkLoginStatus().catch(
        () => ({ loggedIn: true }) as LoginState,
      );
      saveCookie(newCookie, { nickname: state.nickname, userId: state.userId });
      return { status: 'confirmed', login: state };
    }

    throw new Error(resp?.message || `未知的扫码状态码 ${String(code)}`);
  }

  async checkLoginStatus(): Promise<LoginState> {
    if (!this.cookie) return { loggedIn: false };

    const raw = await this.call('login_status');
    const status = unwrap<{ data?: { profile?: any } | null; code?: number }>(raw);
    const profile = status?.data?.profile;
    if (!profile) return { loggedIn: false };

    return {
      loggedIn: true,
      nickname: profile.nickname,
      userId: String(profile.userId ?? ''),
      avatarUrl: profile.avatarUrl,
    };
  }

  /** 账号信息（用于拉取「我创建的歌单」） */
  private async getUid(): Promise<string> {
    const raw = await this.call('user_account');
    const account = unwrap<{
      account?: { id?: number } | null;
      profile?: { userId?: number } | null;
    }>(raw);
    const uid = account?.account?.id ?? account?.profile?.userId;
    if (!uid) throw new Error('未登录或无法获取用户 ID');
    return String(uid);
  }

  // ---------------- 拉取 ----------------

  async getUserPlaylists(): Promise<PlatformPlaylist[]> {
    const uid = await this.getUid();
    const raw = await this.call('user_playlist', { uid, limit: 1000 });
    const resp = unwrap<{ playlist?: any[] }>(raw);
    const list = resp?.playlist ?? [];

    return list.map((item) => ({
      id: String(item.id),
        canAppend: item.creator?.userId != null && String(item.creator.userId) === uid,
      name: item.name ?? '',
      platform: 'netease' as const,
      trackCount: item.trackCount ?? 0,
      creatorName: item.creator?.nickname,
      fetchedAt: new Date().toISOString(),
    }));
  }

  async getPlaylistTracks(playlistId: string): Promise<SongItem[]> {
    const rawDetail = await this.call('playlist_detail', { id: playlistId });
    const detail = unwrap<{ playlist?: { tracks?: any[]; trackIds?: any[] } }>(rawDetail);

    // playlist_detail 只给前若干首，完整列表走 playlist_track_all
    let tracks = detail?.playlist?.tracks ?? [];
    const total = detail?.playlist?.trackIds?.length ?? tracks.length;
    if (total > tracks.length) {
      const complete = new Map<string, any>();
      for (let offset = 0; offset < total; offset += 500) {
        const rawAll = await this.call('playlist_track_all', { id: playlistId, limit: 500, offset });
        const all = unwrap<{ songs?: any[] }>(rawAll);
        if (!Array.isArray(all?.songs)) throw new Error('歌单歌曲响应不完整，已停止拉取');
        for (const track of all.songs) complete.set(String(track.id), track);
      }
      tracks = [...complete.values()];
    }

    return tracks.map((track) => {
      const artists = Array.isArray(track.ar)
        ? track.ar
        : Array.isArray(track.artists)
          ? track.artists
          : [];
      return {
        id: `netease-${track.id}`,
        platform: 'netease' as const,
        platformTrackId: String(track.id),
        title: track.name ?? '',
        artist: artists.map((a: any) => a?.name).filter(Boolean).join(' / ') || '未知歌手',
        album: track.al?.name ?? track.album?.name,
        durationMs: track.dt ?? track.duration,
        status: 'pending' as const,
        target_playlist: undefined,
        originPlaylistId: playlistId,
        importedAt: new Date().toISOString(),
      };
    });
  }

  async getPlaylistTrackIds(playlistId: string): Promise<string[]> {
    const detail = unwrap<{ playlist?: { trackIds?: Array<{ id: number | string }>; trackCount?: number } }>(await this.call('playlist_detail', { id: playlistId }));
    const ids = detail?.playlist?.trackIds;
    if (!Array.isArray(ids) || (detail.playlist?.trackCount ?? 0) > ids.length) throw new Error('目标歌单 ID 列表不完整，暂不写入');
    return ids.map((t) => String(t.id));
  }

  // ---------------- Phase 2.5：只读情报接口 ----------------

  /**
   * 按歌名 + 歌手搜索曲目。
   * 用于把非网易云来源的曲目映射到一个可用的 trackId，再抓热评与歌词。
   * 只在复核流程里用，不参与任何写操作。
   */
  async searchSong(title: string, artist: string): Promise<{ platformTrackId: string } | null> {
    const raw = await this.call('cloudsearch', {
      keywords: `${title} ${artist}`.trim(),
      type: 1,
      limit: 3,
    });
    const body = unwrap<{ result?: { songs?: any[] } }>(raw);
    const songs = body?.result?.songs;
    if (!Array.isArray(songs) || songs.length === 0) return null;

    // 优先选歌手名匹配上的那条，避免同名曲目串味
    const wanted = artist.toLowerCase().replace(/\s+/g, '');
    const matched = songs.find((song) => {
      const names = (Array.isArray(song?.ar) ? song.ar : Array.isArray(song?.artists) ? song.artists : [])
        .map((a: any) => String(a?.name ?? '').toLowerCase().replace(/\s+/g, ''))
        .join('/');
      return wanted.length > 0 && names.includes(wanted);
    });

    const chosen = matched ?? songs[0];
    if (!chosen?.id) return null;
    return { platformTrackId: String(chosen.id) };
  }

  /** 拉取热评文本。优先 hotComments，不足时用普通 comments 补 */
  async getHotComments(trackId: string, limit = 10): Promise<{ comments: string[] }> {
    const raw = await this.call('comment_music', { id: trackId, type: 0, limit });
    const body = unwrap<{ hotComments?: any[]; comments?: any[] }>(raw);
    const hot = Array.isArray(body?.hotComments) ? body.hotComments : [];
    const normal = Array.isArray(body?.comments) ? body.comments : [];

    const pick = [...hot, ...normal]
      .map((item) => (typeof item?.content === 'string' ? item.content : ''))
      .filter((text) => text.trim().length > 0);

    // 去重后再截断，避免同一条评论在 hot 与 normal 里重复出现
    const unique = Array.from(new Set(pick));
    return { comments: unique.slice(0, Math.max(1, limit)) };
  }

  /** 查询歌词。nolyric / uncollected 视为无歌词；纯器乐通常落在这里 */
  async getLyricInfo(trackId: string): Promise<{ available: boolean; lineCount: number }> {
    const raw = await this.call('lyric', { id: trackId });
    const body = unwrap<{ lrc?: { lyric?: string }; nolyric?: boolean; uncollected?: boolean }>(
      raw,
    );

    const lyric = typeof body?.lrc?.lyric === 'string' ? body.lrc.lyric : '';
    if (body?.nolyric || body?.uncollected || !lyric.trim()) {
      return { available: false, lineCount: 0 };
    }

    const lineCount = lyric
      .split('\n')
      .filter((line) => line.trim() && !/^\[[a-z]+:.*\]$/i.test(line.trim())).length;

    return { available: lineCount > 0, lineCount };
  }

  // ---------------- 写入（只增） ----------------

  async createPlaylist(name: string): Promise<{ playlistId: string; name: string }> {
    const raw = await this.call('playlist_create', { name, privacy: 0 });
    const resp = unwrap<{ id?: number | string; playlist?: { id?: number | string } }>(raw);
    const id = resp?.id ?? resp?.playlist?.id;
    if (!id) throw new Error('新建歌单失败：接口未返回歌单 ID');
    return { playlistId: String(id), name };
  }

  /**
   * 加歌。通过 SDK playlist_tracks 固定执行 add，
   * 但为了与其他平台行为一致、也为了节流，这里仍按 chunkSize 切批。
   */
  async addTracksToPlaylist(
    playlistId: string,
    trackIds: string[],
    options: { chunkSize?: number; throttleMs?: number } = {},
  ): Promise<AddTracksResult> {
    const chunkSize = options.chunkSize ?? 30;
    const throttleMs = options.throttleMs ?? 1000;
    const accepted: string[] = [];
    const rejected: Array<{ trackId: string; reason: string }> = [];

    for (let i = 0; i < trackIds.length; i += chunkSize) {
      const batch = trackIds.slice(i, i + chunkSize);
      try {
        const raw = await this.call('playlist_tracks', {
          op: 'add',
          pid: playlistId,
          tracks: batch.join(','),
        });
        // 业务码在 body.code 里；body.data 里没有 code 字段
        const body = unwrap<{ code?: number; message?: string }>(unwrap(raw));
        if ([429, 502, 503, 504].includes(body?.code ?? 0)) throw new Error(`HTTP ${body.code}：${body.message ?? '暂时不可用'}`);
        if (isSuccessCode(body?.code)) {
          accepted.push(...batch);
        } else {
          const reason = body?.message || `接口返回 code=${String(body?.code)}`;
          for (const id of batch) rejected.push({ trackId: id, reason });
        }
      } catch (error) {
        const reason = (error as Error).message;
        // The request may have succeeded remotely. Let SafeSync reconcile before retrying.
        if (/429|502|503|504|超时|timeout|ECONN|ETIMEDOUT/i.test(reason)) throw error;
        for (const id of batch) rejected.push({ trackId: id, reason });
      }

      if (i + chunkSize < trackIds.length) {
        await new Promise((r) => setTimeout(r, throttleMs));
      }
    }

    return { added: accepted, rejected };
  }
}

export function createNeteaseAdapter(): NeteaseAdapter {
  return new NeteaseAdapter();
}
