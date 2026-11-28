/**
 * MusicPlatformAdapter —— 平台接入的唯一契约。
 *
 * 设计红线（贯穿 Phase 3 / Phase 4）：
 * 1. 不实现任何删除 / 清空 / 覆盖能力。接口里没有 deleteTrack、没有 updatePlaylist。
 * 2. 所有加密、签名、扫码轮询一律委派给成熟开源库，本仓库不手写 weapi/eapi。
 * 3. Cookie / token 只落本地磁盘，绝不上行到第三方。
 *
 * Phase 1 只落接口与「未接实现」的占位，Phase 3 用
 * @neteasecloudmusicapienhanced/api 填充 netease，Phase 4 用 qq-music-cli 子进程填充 qq。
 */
import type { PlatformPlaylist, SongItem } from '@musicmanage/shared';

export type AdapterPlatform = 'netease' | 'qq';

export interface LoginState {
  loggedIn: boolean;
  nickname?: string;
  userId?: string;
  avatarUrl?: string;
  /** 登录态失效时间，缺省表示长期有效直到主动退出 */
  expiresAt?: string;
}

export interface LoginQr {
  /** 二维码内容的 base64（不含 data: 前缀） */
  qrBase64: string;
  /** 轮询用的 key，由底层库给出 */
  key: string;
  expiresInSeconds: number;
}

export type QrStatus = 'waiting' | 'scanned' | 'confirmed' | 'expired';

export interface AddTracksResult {
  /** 平台已成功接收（或本就在歌单中）的曲目 ID */
  added: string[];
  /** 被平台拒绝的曲目 ID（不可用、版权问题等） */
  rejected: Array<{ trackId: string; reason: string }>;
}

export interface MusicPlatformAdapter {
  readonly platform: AdapterPlatform;
  readonly displayName: string;

  /** 是否具备完整实现（Phase 1 网易云/QQ 均为 false） */
  readonly implemented: boolean;

  /** 能力声明：前端据此决定按钮是否置灰 */
  readonly capabilities: {
    qrLogin: boolean;
    pullPlaylists: boolean;
    createPlaylist: boolean;
    addTracks: boolean;
  };

  login(): Promise<LoginState | LoginQr>;
  checkLoginStatus(): Promise<LoginState>;
  getUserPlaylists(): Promise<PlatformPlaylist[]>;
  getPlaylistTracks(playlistId: string): Promise<SongItem[]>;
  /** 完整 ID 列表用于同步核对（含不可播放曲目）。 */
  getPlaylistTrackIds?(playlistId: string): Promise<string[]>;

  /** 只新建。调用前由上层 Dry Run 确认过名字，避免重名覆盖 */
  createPlaylist(name: string): Promise<{ playlistId: string; name: string }>;

  /**
   * 批量添加。实现方必须自己遵守 chunkSize / throttleMs，
   * 并把「单批失败」隔离成可重试的局部错误，不能整单回滚。
   */
  addTracksToPlaylist(
    playlistId: string,
    trackIds: string[],
    options?: { chunkSize?: number; throttleMs?: number },
  ): Promise<AddTracksResult>;

  // ---------------- Phase 2.5：只读的情报接口 ----------------
  // 这三个方法只「读」，用于联网复核时补充外部证据。
  // 它们不是所有平台都支持，未实现时返回 null / 空，而不是抛错。

  /** 按歌名+歌手搜索曲目，用于把非本平台的曲目映射到 platformTrackId */
  searchSong?(title: string, artist: string): Promise<{ platformTrackId: string } | null>;

  /** 拉取热评文本（按热度排序的前 N 条） */
  getHotComments?(trackId: string, limit?: number): Promise<{ comments: string[] }>;

  /** 查询是否有歌词以及行数 */
  getLyricInfo?(trackId: string): Promise<{ available: boolean; lineCount: number }>;
}

/** Phase 1 的统一占位实现：所有方法显式抛错，避免前端误以为已接通 */
export function createUnimplementedAdapter(
  platform: AdapterPlatform,
  displayName: string,
  phase: number,
  hints: string[],
): MusicPlatformAdapter {
  const notReady = (method: string): never => {
    throw new AdapterNotReadyError(platform, displayName, method, phase, hints);
  };

  return {
    platform,
    displayName,
    implemented: false,
    capabilities: {
      qrLogin: false,
      pullPlaylists: false,
      createPlaylist: false,
      addTracks: false,
    },
    async login() {
      return notReady('login');
    },
    async checkLoginStatus() {
      return notReady('checkLoginStatus');
    },
    async getUserPlaylists() {
      return notReady('getUserPlaylists');
    },
    async getPlaylistTracks() {
      return notReady('getPlaylistTracks');
    },
    async createPlaylist() {
      return notReady('createPlaylist');
    },
    async addTracksToPlaylist() {
      return notReady('addTracksToPlaylist');
    },
  };
}

export class AdapterNotReadyError extends Error {
  constructor(
    readonly platform: AdapterPlatform,
    readonly displayName: string,
    readonly method: string,
    readonly phase: number,
    readonly hints: string[],
  ) {
    super(`${displayName} 适配器尚未接通（Phase ${phase}），暂不支持 ${method}()`);
    this.name = 'AdapterNotReadyError';
  }
}
