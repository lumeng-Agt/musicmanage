/**
 * QQ 音乐适配器：通过 qq-music-cli 子进程桥接。
 *
 * 为什么用子进程而不是 HTTP：
 * QQ 音乐没有官方开放 API，社区库都依赖签名算法。用成熟 CLI 把签名、
 * 重试、风控退避留在 CLI 内部，本仓库只解析它输出的 JSON —— 同样满足
 * 「不手写加密」的红线。
 *
 * CLI 契约（v0.5.5）：
 * - stdout 只有一个 JSON 文档；stderr 每行一个 JSON 事件
 * - 退出码：0 成功 / 1 api / 2 usage / 3 auth / 4 risk_control / 5 network
 * - 写命令都有 --dry-run
 *
 * 安全：用 execFile 而不是 exec，避免 shell 注入；歌名等参数作为 argv 传递。
 */
import { execFile } from 'node:child_process';
import type { PlatformPlaylist, SongItem } from '@musicmanage/shared';
import type {
  AddTracksResult,
  LoginQr,
  LoginState,
  MusicPlatformAdapter,
  QrStatus,
} from './types.js';

const DEFAULT_BIN = process.env.QQMUSIC_BIN || 'qqmusic';
const DEFAULT_TIMEOUT = 60_000;

interface CliError extends Error {
  kind?: string;
  exitCode?: number;
}

function makeError(message: string, kind: string, exitCode: number): CliError {
  const error = new Error(message) as CliError;
  error.kind = kind;
  error.exitCode = exitCode;
  return error;
}

/** 退出码 → 用户可读的中文原因 */
function explainExit(code: number): { kind: string; message: string } {
  switch (code) {
    case 1:
      return { kind: 'api', message: 'QQ 音乐接口返回错误' };
    case 2:
      return { kind: 'usage', message: '命令用法有误' };
    case 3:
      return { kind: 'auth', message: '未登录或登录已失效，请重新扫码' };
    case 4:
      return { kind: 'risk_control', message: 'QQ 音乐判定请求过于频繁，已触发风控' };
    case 5:
      return { kind: 'network', message: '网络失败或被平台限流' };
    default:
      return { kind: 'unknown', message: `CLI 退出码 ${code}` };
  }
}

export class QqCliAdapter implements MusicPlatformAdapter {
  readonly platform = 'qq' as const;
  readonly displayName = 'QQ 音乐';
  readonly implemented = true;
  readonly capabilities = {
    qrLogin: true,
    pullPlaylists: true,
    createPlaylist: true,
    addTracks: true,
  };

  private bin: string;
  /** CLI 是否可得，首次探测后缓存，避免每次都 spawn 失败 */
  private available: boolean | null = null;

  constructor(bin = DEFAULT_BIN) {
    this.bin = bin;
  }

  /** 探测 CLI 是否安装：不装也不影响应用其余功能 */
  async isAvailable(): Promise<boolean> {
    if (this.available !== null) return this.available;
    this.available = await new Promise<boolean>((resolve) => {
      execFile(this.bin, ['--version'], { timeout: 10_000 }, (error, stdout) => {
        if (error) {
          resolve(false);
          return;
        }
        resolve(stdout.includes('version'));
      });
    });
    return this.available;
  }

  /** 统一执行入口：解析 stdout JSON，按退出码归类错误 */
  private run(args: string[], input?: string): Promise<any> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.bin,
        args,
        { timeout: DEFAULT_TIMEOUT, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => {
          if (error) {
            const code = typeof (error as any).code === 'number' ? (error as any).code : -1;
            const explained = explainExit(code);
            // CLI 的错误详情在 stderr 的 {"error":{...}} 里
            let detail = explained.message;
            const stderrLine = String(stderr || '')
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean)
              .pop();
            if (stderrLine) {
              try {
                const parsed = JSON.parse(stderrLine);
                if (parsed?.error?.message) detail = parsed.error.message;
              } catch {
                // stderr 是 Click 的文字提示，直接用原文
                if (stderrLine.length < 200) detail = stderrLine;
              }
            }
            reject(makeError(detail, explained.kind, code));
            return;
          }

          const text = String(stdout || '').trim();
          if (!text) {
            resolve(null);
            return;
          }
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(makeError('CLI 输出不是合法 JSON', 'api', 1));
          }
        },
      );
      if (input !== undefined && child.stdin) {
        child.stdin.write(input);
        child.stdin.end();
      }
    });
  }

  // ---------------- 登录 ----------------

  async login(): Promise<LoginQr> {
    if (!(await this.isAvailable())) {
      throw new Error(
        '未检测到 qqmusic 命令。请先安装 qq-music-cli（见 docs/ROADMAP.md），或设置环境变量 QQMUSIC_BIN 指向可执行文件',
      );
    }
    const resp = await this.run(['login', '--qr']);
    const qrBase64 = resp?.qr_image ?? resp?.qr_base64 ?? '';
    const key = resp?.key ?? resp?.login_key ?? '';
    if (!qrBase64) throw new Error('CLI 未返回二维码图片');
    return {
      qrBase64: String(qrBase64).replace(/^data:image\/\w+;base64,/, ''),
      key,
      expiresInSeconds: resp?.expires_in ?? 300,
    };
  }

  /**
   * CLI 的登录是一次性阻塞命令，没有独立轮询接口。
   * 因此二维码登录由 `login()` 同步完成后调用 `checkLoginStatus()` 确认，
   * 这里如实返回「已确认」或「等待」，不假装存在细粒度状态机。
   */
  async pollQr(): Promise<{ status: QrStatus; login?: LoginState }> {
    const state = await this.checkLoginStatus();
    if (state.loggedIn) return { status: 'confirmed', login: state };
    return { status: 'waiting' };
  }

  async checkLoginStatus(): Promise<LoginState> {
    if (!(await this.isAvailable())) {
      return { loggedIn: false };
    }
    try {
      const resp = await this.run(['status']);
      if (!resp || resp.logged_in === false || resp.loggedIn === false) {
        return { loggedIn: false };
      }
      return {
        loggedIn: Boolean(resp.logged_in ?? resp.loggedIn ?? true),
        nickname: resp.nickname ?? resp.user?.nickname,
        userId: resp.uin ? String(resp.uin) : resp.user?.id ? String(resp.user.id) : undefined,
      };
    } catch (error) {
      const err = error as CliError;
      if (err.kind === 'auth') return { loggedIn: false };
      throw error;
    }
  }

  // ---------------- 拉取 ----------------

  async getUserPlaylists(): Promise<PlatformPlaylist[]> {
    const resp = await this.run(['playlists', '--compact']);
    const list: any[] = Array.isArray(resp) ? resp : (resp?.playlists ?? []);

    return list.map((item) => ({
      id: String(item.dir_id ?? item.tid ?? item.id ?? ''),
      name: item.name ?? '',
      platform: 'qq' as const,
      trackCount: item.song_count ?? item.songCount ?? 0,
      fetchedAt: new Date().toISOString(),
    }));
  }

  async getPlaylistTracks(playlistId: string): Promise<SongItem[]> {
    const resp = await this.run(['show', playlistId, '--compact', '--limit', '10000']);
    const songs: any[] = resp?.songs ?? [];

    return songs.map((song) => {
      // QQ 音乐的歌曲 id 与 mid 并存，写入时 CLI 接受 "id:type" 或 mid
      const type = song.type ?? 0;
      const platformTrackId = song.id ? `${song.id}:${type}` : String(song.mid ?? '');
      return {
        id: `qq-${platformTrackId}`,
        platform: 'qq' as const,
        platformTrackId,
        title: song.name ?? '',
        artist: song.artist ?? (Array.isArray(song.singers)
          ? song.singers.map((s: any) => s?.name).filter(Boolean).join(' / ')
          : '未知歌手'),
        album: song.album?.name ?? song.album,
        durationMs: song.duration ? Number(song.duration) * 1000 : undefined,
        status: 'pending' as const,
        originPlaylistId: playlistId,
        importedAt: new Date().toISOString(),
      };
    });
  }

  // ---------------- 写入（只增） ----------------

  async createPlaylist(name: string): Promise<{ playlistId: string; name: string }> {
    const resp = await this.run(['create', name, '--compact']);
    const playlist = resp?.playlist;
    if (!resp?.created) {
      // 同名已存在时 CLI 返回 created:false 并给出已有歌单
      if (playlist?.dir_id || playlist?.tid) {
        return { playlistId: String(playlist.dir_id ?? playlist.tid), name };
      }
      throw new Error(resp?.note || '新建歌单失败');
    }
    const id = playlist?.dir_id ?? playlist?.tid;
    if (!id) throw new Error('新建歌单成功但未返回歌单 ID');
    return { playlistId: String(id), name };
  }

  async addTracksToPlaylist(
    playlistId: string,
    trackIds: string[],
    options: { chunkSize?: number; throttleMs?: number } = {},
  ): Promise<AddTracksResult> {
    if (trackIds.length === 0) return { added: [], rejected: [] };

    // CLI 自己按每批 20 首、间隔 0.8-1.6s 处理节流，
    // 这里仍按 chunkSize 分批，避免一次传上千个参数撑爆命令行长度。
    const chunkSize = Math.min(options.chunkSize ?? 30, 60);
    const accepted: string[] = [];
    const rejected: Array<{ trackId: string; reason: string }> = [];

    for (let i = 0; i < trackIds.length; i += chunkSize) {
      const batch = trackIds.slice(i, i + chunkSize);
      try {
        // --stdin 避免命令行参数过长（Windows 有 32k 限制）
        const resp = await this.run(['add', playlistId, '--stdin', '--compact'], batch.join('\n'));
        const added: any[] = resp?.added ?? [];
        const present: any[] = resp?.already_present ?? [];
        if (added.length > 0) {
          accepted.push(
            ...added.map((item: any) => (item.id ? `${item.id}:${item.type ?? 0}` : String(item.mid))),
          );
        }
        // 本来就在歌单里也算成功（不重复添加）
        for (const item of present) {
          const key = item.id ? `${item.id}:${item.type ?? 0}` : String(item.mid);
          if (!accepted.includes(key)) accepted.push(key);
        }
      } catch (error) {
        const err = error as CliError;
        const reason = err.message;
        for (const id of batch) rejected.push({ trackId: id, reason });
      }

      if (i + chunkSize < trackIds.length) {
        await new Promise((r) => setTimeout(r, options.throttleMs ?? 1000));
      }
    }

    return { added: accepted, rejected };
  }
}

export function createQqAdapter(): QqCliAdapter {
  return new QqCliAdapter();
}
