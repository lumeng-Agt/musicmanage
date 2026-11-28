/**
 * HTTP 路由层。
 *
 * 约定：
 * - 所有响应都是 JSON，错误统一 { error, message }
 * - 导入/导出/重算这类会改变数据的接口返回最新 stats，前端一次刷到位
 */
import type { FastifyInstance } from 'fastify';
import {
  computeStats,
  exportToCsv,
  exportToJson,
  exportToText,
  filterSongs,
  isTargetPlaylist,
  SCENES,
  DEFAULT_PREFERENCES,
  type Settings,
  type SongItem,
  type TargetPlaylist,
} from '@musicmanage/shared';
import { library } from './lib/libraryService.js';
import { adapterSummaryWithRuntime, getAdapter } from './adapters/index.js';
import type { MusicPlatformAdapter } from './adapters/types.js';
import { loadSettings, maskSettings, saveSettings, STORAGE_PATHS, listSnapshots, snapshotLibrary } from './store/jsonStore.js';
import { probe } from './ai/openaiClient.js';
import { taggingJob } from './ai/tagging.js';
import { webReviewJob } from './ai/webReview.js';
import { safeSync as syncRunner } from './sync/safeSync.js';
import { journal } from './jobs/journal.js';
import { evaluation } from './lib/evaluation.js';
import { registerMaintenanceRoutes } from './maintenanceRoutes.js';
import { registerPlaylistRoutes } from './playlistRoutes.js';

async function launchAnalysis(kind: 'ai' | 'review', songs: SongItem[], settings: Settings, resumeId?: string, overwriteManual = false) {
  if (taggingJob.isRunning || webReviewJob.isRunning || syncRunner.isRunning) throw new Error('已有任务运行中');
  await snapshotLibrary(kind === 'ai' ? 'before-analysis' : 'before-review');
  if (resumeId) await journal.resume(resumeId);
  const jobId = resumeId ?? await journal.start(kind, songs);
  const failed = async (id: string, message: string, evidence?: SongItem['evidence']) => {
    if (kind === 'review') await library.markReviewFailed(id, message, evidence);
    await journal.item(jobId, id, message.includes('校验') ? 'invalid' : 'failed', message);
  };
  const work = kind === 'ai'
    ? taggingJob.run(songs, settings, async (id, tag) => {
        const updated = await library.applyTag(id, tag, overwriteManual, jobId);
        await journal.item(jobId, id, updated?.humanReviewed && !overwriteManual ? 'skipped' : 'done');
      }, failed)
    : webReviewJob.run(songs, settings, async (id, payload) => {
        const updated = await library.applyReview(id, { ...payload, taskId: jobId });
        await journal.item(jobId, id, updated?.humanReviewed ? 'skipped' : 'done');
      }, async (id, evidence) => {
        await library.markReviewedNoSignal(id, evidence, jobId);
        await journal.item(jobId, id, 'no_signal', '未找到有效证据，保留原判断');
      }, failed);
  void work.then((progress) => journal.finish(jobId, progress.state === 'cancelled' ? 'cancelled' : progress.state === 'failed' ? 'failed' : 'done', progress.message))
    .catch((error) => journal.finish(jobId, 'failed', (error as Error).message)).catch((error) => console.error('任务日志保存失败', error));
  return jobId;
}

const ok = <T>(data: T) => ({ ok: true as const, data });

export async function registerRoutes(app: FastifyInstance) {
  await registerMaintenanceRoutes(app);
  await registerPlaylistRoutes(app);
  app.addHook('preHandler', async (request, reply) => {
    const path = request.url.split('?')[0];
    if (request.method === 'POST' && ['/api/maintenance/reset-mock', '/api/maintenance/clear', '/api/maintenance/restore'].includes(path)
      && (await journal.list()).some((j) => j.state === 'running')) return reply.code(409).send({ message: '请先停止正在运行的任务，再维护曲库' });
  });
  app.get('/api/health', async () => ({
    ok: true,
    name: 'musicmanage-server',
    version: '0.1.0',
    phase: 4,
    storageFile: STORAGE_PATHS.LIBRARY_FILE,
    uptimeSeconds: Math.round(process.uptime()),
  }));

  // ---------------- 歌单库 ----------------
  app.get('/api/songs', async (request) => {
    const query = request.query as Record<string, string | undefined>;
    const songs = await library.songs();
    const filtered = query.filter
      ? filterSongs(songs, {
          filters: { search: query.filter },
          sort: (query.sort as never) ?? 'recent',
          direction: 'asc',
        })
      : songs;
    return ok({ songs: filtered, total: songs.length, stats: computeStats(songs), lastPull: (await library.get()).lastPull });
  });

  app.post<{ Body: { title: string; artist: string; album?: string; energy?: SongItem['energy'] } }>(
    '/api/songs',
    async (request, reply) => {
      const body = request.body;
      if (!body?.title?.trim() || !body?.artist?.trim()) {
        return reply.code(400).send({ error: 'BAD_REQUEST', message: '歌名与歌手必填' });
      }
      const song = await library.createSong({ ...body, title: body.title.trim(), artist: body.artist.trim() });
      return ok(song);
    },
  );

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
    '/api/songs/:id',
    async (request, reply) => {
      const patch = { ...request.body } as Partial<SongItem> & {
        target_playlist?: TargetPlaylist | null;
      };

      if (patch.target_playlist !== undefined && patch.target_playlist !== null) {
        if (!isTargetPlaylist(patch.target_playlist)) {
          return reply
            .code(400)
            .send({ error: 'BAD_REQUEST', message: `未知场景: ${patch.target_playlist}` });
        }
      }
      if (patch.energy !== undefined && (!Number.isInteger(patch.energy) || patch.energy < 1 || patch.energy > 5)) {
        return reply.code(400).send({ error: 'BAD_REQUEST', message: '能量值必须在 1-5 之间' });
      }
      if (patch.personalTags !== undefined && (!Array.isArray(patch.personalTags) || patch.personalTags.some((t) => typeof t !== 'string'))) return reply.code(400).send({ message: '个人标签必须是文本数组' });

      const song = await library.updateSong(request.params.id, patch);
      if (!song) return reply.code(404).send({ error: 'NOT_FOUND', message: '曲目不存在' });
      return ok(song);
    },
  );

  app.post<{ Body: { ids: string[]; patch: Record<string, unknown> } }>(
    '/api/songs/bulk',
    async (request, reply) => {
      const { ids, patch } = request.body ?? { ids: [], patch: {} };
      if (!Array.isArray(ids) || ids.length === 0) {
        return reply.code(400).send({ error: 'BAD_REQUEST', message: 'ids 不能为空' });
      }
      const result = await library.updateMany(ids, patch as never);
      return ok({ ...result, stats: await library.stats() });
    },
  );

  app.post<{ Body: { ids: string[] } }>('/api/songs/delete', async (request, reply) => {
    const ids = request.body?.ids;
    if (!Array.isArray(ids) || ids.length === 0) {
      return reply.code(400).send({ error: 'BAD_REQUEST', message: 'ids 不能为空' });
    }
    const result = await library.deleteSongs(ids);
    return ok({ ...result, stats: await library.stats() });
  });

  /** Phase 1：用确定性规则重算归类，不调 AI */
  app.post('/api/songs/remap', async () => {
    const result = await library.remapAll();
    const songs = await library.songs();
    return ok({ ...result, songs, stats: computeStats(songs) });
  });

  // ---------------- 导入 / 导出 ----------------
  app.post<{
    Body: { content: string; format?: 'auto' | 'text' | 'csv' | 'json'; platform?: SongItem['platform'] };
  }>('/api/import', async (request, reply) => {
    const { content, format = 'auto', platform = 'manual' } = request.body ?? {};
    if (!content || !content.trim()) {
      return reply.code(400).send({ error: 'BAD_REQUEST', message: '导入内容为空' });
    }
    const result = await library.import(content, format, platform);
    const songs = await library.songs();
    return ok({ ...result, songs, stats: computeStats(songs) });
  });

  app.get<{ Params: { format: string }; Querystring: { scene?: string } }>(
    '/api/export/:format',
    async (request, reply) => {
      const { format } = request.params;
      const scene = request.query.scene;
      const all = await library.songs();
      const songs =
        scene && isTargetPlaylist(scene) ? all.filter((s) => s.target_playlist === scene) : all;

      const stamp = new Date().toISOString().slice(0, 10);
      const suffix = scene && isTargetPlaylist(scene) ? `-${scene}` : '';

      if (format === 'txt') {
        reply.header('Content-Type', 'text/plain; charset=utf-8');
        reply.header('Content-Disposition', `attachment; filename="playlist${suffix}-${stamp}.txt"`);
        return exportToText(songs);
      }
      if (format === 'csv') {
        reply.header('Content-Type', 'text/csv; charset=utf-8');
        reply.header('Content-Disposition', `attachment; filename="playlist${suffix}-${stamp}.csv"`);
        return `\uFEFF${exportToCsv(songs)}`;
      }
      if (format === 'json') {
        reply.header('Content-Type', 'application/json; charset=utf-8');
        reply.header('Content-Disposition', `attachment; filename="playlist${suffix}-${stamp}.json"`);
        return exportToJson(songs);
      }
      return reply.code(400).send({ error: 'BAD_REQUEST', message: `不支持的导出格式: ${format}` });
    },
  );

  // ---------------- 场景 / 统计 ----------------
  app.get('/api/scenes', async () => ok(SCENES));
  app.get('/api/stats', async () => ok(await library.stats()));

  app.get('/api/playlists', async () => ok((await library.get()).sourcePlaylists));

  // ---------------- 平台适配器 ----------------
  // 带运行时探测：QQ 依赖外部 CLI，未安装要让前端能看出来
  app.get('/api/platforms', async () => ok(await adapterSummaryWithRuntime()));

  app.get<{ Params: { platform: 'netease' | 'qq' } }>(
    '/api/platforms/:platform/status',
    async (request) => {
      const { platform } = request.params;
      const adapter = getAdapter(platform);
      if (!adapter.implemented) {
        return ok({
          platform,
          implemented: false,
          loggedIn: false,
          message: `${adapter.displayName} 适配器将在 Phase ${platform === 'netease' ? 3 : 4} 接通`,
        });
      }
      const state = await adapter.checkLoginStatus();
      return ok({ platform, implemented: true, ...state });
    },
  );

  // ---------------- 同步计划（Dry Run） ----------------
  app.post<{ Body: { platform?: 'netease' | 'qq'; scenes?: TargetPlaylist[]; choices?: Record<string, string>; resumeJobId?: string; songIds?: string[]; sortPreset?: 'original' | 'energy' | 'language' | 'arc'; targetPlaylistId?: string } }>('/api/sync/plan', async (request) => {
    const body = request.body ?? {};
    const scenes = (body.scenes ?? []).filter(isTargetPlaylist);
    return ok(await syncRunner.prepare(getAdapter(body.platform ?? 'netease'), await loadSettings(), { ...body, scenes }));
  });

  // ================= Phase 2：AI 批量打标 =================

  app.get('/api/ai/progress', async () => ok(taggingJob.getProgress()));

  app.get('/api/ai/stream', (request, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write('retry: 2000\n\n');

    const send = (progress: unknown) => {
      reply.raw.write(`data: ${JSON.stringify(progress)}\n\n`);
    };
    const unsubscribe = taggingJob.subscribe(send);
    const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), 15_000);

    request.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  app.post<{
    Body: { songIds?: string[]; overwriteManual?: boolean; onlyPending?: boolean };
  }>('/api/ai/run', async (request, reply) => {
    if (taggingJob.isRunning) {
      return reply.code(409).send({ error: 'CONFLICT', message: '已有打标任务在运行' });
    }

    const settings = await loadSettings();
    if (!settings.ai.apiKey.trim()) {
      return reply
        .code(400)
        .send({ error: 'AI_NOT_CONFIGURED', message: '请先在设置页配置 API Key' });
    }

    const body = request.body ?? {};
    const { candidates, skipped } = await library.taggingCandidates({
      songIds: body.songIds,
      overwriteManual: body.overwriteManual === true,
      onlyPending: body.onlyPending !== false,
    });

    if (candidates.length === 0) {
      return ok({ started: false, skipped, message: '没有需要分析的曲目' });
    }

    await launchAnalysis('ai', candidates, settings, undefined, body.overwriteManual === true);

    return ok({ started: true, queued: candidates.length, skipped });
  });

  app.post('/api/ai/cancel', async () => {
    taggingJob.cancel();
    return ok(taggingJob.getProgress());
  });

  // ================= Phase 2.5：低置信度联网复核 =================

  app.get('/api/review/progress', async () => ok(webReviewJob.getProgress()));

  app.get('/api/review/stream', (request, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write('retry: 2000\n\n');

    const send = (progress: unknown) => {
      reply.raw.write(`data: ${JSON.stringify(progress)}\n\n`);
    };
    const unsubscribe = webReviewJob.subscribe(send);
    const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), 15_000);

    request.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  /** 待复核数量 + 各情报源配置状态，供前端渲染按钮与提示 */
  app.get('/api/review/candidates', async () => {
    const settings = await loadSettings();
    const candidates = await library.webReviewCandidates();
    // 已经复核过、但依然是 low 的曲目：不是「没查」，是「查了也没把握」。
    // 它们不出现在候选里（避免每次刷新都重复烧 token），但用户应该能主动重查——
    // 尤其是采集逻辑或数据源升级之后（例如新增了 Last.fm / 搜索兜底）。
    const songs = await library.songs();
    const stillLowAfterReview = songs.filter(
      (song) =>
        song.confidence === 'low' &&
        song.webReviewed === true &&
        !song.humanReviewed && song.analysisSource !== 'manual',
    ).length;

    return ok({
      count: candidates.length,
      stillLowAfterReview,
      // 有 AI Key 才能做复核（否则拿不到判定）
      aiReady: settings.ai.apiKey.trim().length > 0,
      lastfmConfigured: settings.review.lastfmApiKey.trim().length > 0,
      searchConfigured:
        settings.review.searchProvider !== 'none' &&
        settings.review.searchApiKey.trim().length > 0,
      searchProvider: settings.review.searchProvider,
    });
  });

  app.post<{ Body: { songIds?: string[]; includeReviewed?: boolean } }>(
    '/api/review/run',
    async (request, reply) => {
    if (webReviewJob.isRunning) {
      return reply.code(409).send({ error: 'CONFLICT', message: '已有复核任务在运行' });
    }
    if (taggingJob.isRunning) {
      return reply
        .code(409)
        .send({ error: 'CONFLICT', message: '打标任务进行中，请等待完成后再复核' });
    }

    const settings = await loadSettings();
    if (!settings.ai.apiKey.trim()) {
      return reply
        .code(400)
        .send({ error: 'AI_NOT_CONFIGURED', message: '联网复核需要 AI 接口，请先在设置页配置' });
    }

    const body = request.body ?? {};
    let targets: SongItem[];
    // 支持单首触发：显式指定 songIds 时只复核指定的曲目，
    // 且允许「已复核过」的曲目再次复核（用户主动点「重新复核」的语义）。
    if (Array.isArray(body.songIds) && body.songIds.length > 0) {
      const wanted = new Set(body.songIds);
      const all = await library.songs();
      targets = all.filter(
        (song) =>
          wanted.has(song.id) &&
          song.confidence === 'low' &&
          !song.humanReviewed && song.analysisSource !== 'manual',
      );
    } else if (body.includeReviewed === true) {
      // 重查「已复核但仍是 low」的曲目。
      // 适用场景：采集逻辑升级（例如修好搜索兜底）或新增数据源后，
      // 需要把之前「查过但没查到有效信息」的曲目再查一遍。
      const all = await library.songs();
      targets = all.filter(
        (song) =>
          song.confidence === 'low' &&
          song.webReviewed === true &&
          !song.humanReviewed && song.analysisSource !== 'manual',
      );
    } else {
      targets = await library.webReviewCandidates();
    }

    if (targets.length === 0) {
      return ok({
        started: false,
        message:
          Array.isArray(body.songIds) && body.songIds.length > 0
            ? '所选曲目不是低置信度，无需联网复核'
            : '没有需要复核的低置信度曲目',
      });
    }

    await launchAnalysis('review', targets, settings);

    return ok({ started: true, queued: targets.length });
  });

  app.post('/api/review/cancel', async () => {
    webReviewJob.cancel();
    return ok(webReviewJob.getProgress());
  });

  // ================= Phase 3 / 4：平台适配器 =================

  /** 开始扫码登录，返回二维码 base64 */
  app.post<{ Params: { platform: 'netease' | 'qq' } }>(
    '/api/platforms/:platform/login',
    async (request, reply) => {
      const { platform } = request.params;
      const adapter = getAdapter(platform);
      try {
        const result = await adapter.login();
        if ('qrBase64' in result) {
          return ok({ mode: 'qr', ...result });
        }
        return ok({ mode: 'direct', login: result });
      } catch (error) {
        return reply.code(400).send({ error: 'LOGIN_FAILED', message: (error as Error).message });
      }
    },
  );

  /** 轮询扫码状态 */
  app.get<{ Params: { platform: 'netease' | 'qq' } }>(
    '/api/platforms/:platform/login/poll',
    async (request, reply) => {
      const { platform } = request.params;
      const adapter = getAdapter(platform) as MusicPlatformAdapter & {
        pollQr?: () => Promise<{ status: string; login?: unknown }>;
      };
      if (typeof adapter.pollQr !== 'function') {
        return reply.code(400).send({ error: 'NOT_SUPPORTED', message: '该平台不支持扫码轮询' });
      }
      try {
        return ok(await adapter.pollQr());
      } catch (error) {
        return reply.code(400).send({ error: 'POLL_FAILED', message: (error as Error).message });
      }
    },
  );

  /** 从平台拉取歌单与曲目到本地曲库 */
  app.post<{ Params: { platform: 'netease' | 'qq' }; Body: { playlistIds?: string[] } }>(
    '/api/platforms/:platform/pull',
    async (request, reply) => {
      const { platform } = request.params;
      const adapter = getAdapter(platform);
      const body = request.body ?? {};

      try {
        const status = await adapter.checkLoginStatus();
        if (!status.loggedIn) {
          return reply
            .code(401)
            .send({ error: 'NOT_LOGGED_IN', message: '尚未登录该平台，请先扫码' });
        }

        const playlists = await adapter.getUserPlaylists();
        const wanted = body.playlistIds
          ? playlists.filter((p) => body.playlistIds!.includes(p.id))
          : playlists;

        const collected: SongItem[] = [];
        const seen = new Set<string>();
        for (const playlist of wanted) {
          const tracks = await adapter.getPlaylistTracks(playlist.id);
          for (const track of tracks) {
            const key = `${track.platform}:${track.platformTrackId ?? track.title}|${track.artist}`;
            if (seen.has(key)) continue;
            seen.add(key);
            collected.push(track);
          }
        }

        const saved = await library.replaceFromPlatform(collected, playlists);
        return ok({
          pulled: collected.length,
          total: saved.total,
          playlists: wanted.length,
          stats: computeStats(await library.songs()),
        });
      } catch (error) {
        return reply.code(400).send({ error: 'PULL_FAILED', message: (error as Error).message });
      }
    },
  );

  // ---------------- 同步执行（Dry Run 之后的真实写入） ----------------

  app.get('/api/sync/progress', async () => ok(syncRunner.getProgress()));

  app.get('/api/sync/stream', (request, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write('retry: 2000\n\n');

    const send = (progress: unknown) => {
      reply.raw.write(`data: ${JSON.stringify(progress)}\n\n`);
    };
    const unsubscribe = syncRunner.subscribe(send);
    const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), 15_000);

    request.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  app.post<{ Body: { platform: 'netease' | 'qq'; planId: string; confirmed: boolean } }>('/api/sync/run', async (request, reply) => {
    const body = request.body;
    if (!body?.planId || body.confirmed !== true) return reply.code(400).send({ message: '请先预览并确认具体计划' });
    if (taggingJob.isRunning || webReviewJob.isRunning || syncRunner.isRunning) return reply.code(409).send({ message: '已有任务运行中' });
    try { await syncRunner.validatePlan(getAdapter(body.platform), body.planId); }
    catch (error) { return reply.code(409).send({ message: (error as Error).message }); }
    void syncRunner.run(getAdapter(body.platform), body.planId).catch(() => undefined);
    return ok({ started: true });
  });

  app.post('/api/sync/cancel', async () => {
    syncRunner.cancel();
    return ok(syncRunner.getProgress());
  });


  // ---------------- 设置 ----------------
  app.get('/api/settings', async () => ok(maskSettings(await loadSettings())));

  app.put<{ Body: Record<string, unknown> }>('/api/settings', async (request) => {
    const current = await loadSettings();
    const body = request.body ?? {};
    const aiInput = (body.ai ?? {}) as Record<string, unknown>;
    const syncInput = (body.sync ?? {}) as Record<string, unknown>;
    const reviewInput = (body.review ?? {}) as Record<string, unknown>;

    // 空字符串表示「不修改 Key」，避免前端脱敏后回填把 Key 抹掉
    const keepIfBlank = (value: unknown, fallback: string): string =>
      typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;

    const apiKey = keepIfBlank(aiInput.apiKey, current.ai.apiKey);

    const clamp = (value: unknown, min: number, max: number, fallback: number) => {
      const num = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(num)) return fallback;
      return Math.min(max, Math.max(min, Math.round(num)));
    };

    const p = (body.preferences ?? {}) as Record<string, unknown>;
    const oldPrefs = { ...DEFAULT_PREFERENCES, ...current.preferences };
    const next: Settings = {
      preferences: {
        allowLowVocals: typeof p.allowLowVocals === 'boolean' ? p.allowLowVocals : oldPrefs.allowLowVocals,
        focusMaxEnergy: clamp(p.focusMaxEnergy, 1, 3, oldPrefs.focusMaxEnergy),
        hypeMinEnergy: clamp(p.hypeMinEnergy, 4, 5, oldPrefs.hypeMinEnergy),
        reviewConcurrency: clamp(p.reviewConcurrency, 1, 4, oldPrefs.reviewConcurrency),
        inputPrice: typeof p.inputPrice === 'number' && Number.isFinite(p.inputPrice) ? Math.max(0, p.inputPrice) : oldPrefs.inputPrice,
        outputPrice: typeof p.outputPrice === 'number' && Number.isFinite(p.outputPrice) ? Math.max(0, p.outputPrice) : oldPrefs.outputPrice,
        secondsPerSong: clamp(p.secondsPerSong, 1, 120, oldPrefs.secondsPerSong),
      },
      ai: {
        baseUrl:
          typeof aiInput.baseUrl === 'string' && aiInput.baseUrl.trim()
            ? aiInput.baseUrl.trim()
            : current.ai.baseUrl,
        apiKey,
        model:
          typeof aiInput.model === 'string' && aiInput.model.trim()
            ? aiInput.model.trim()
            : current.ai.model,
        batchSize: clamp(aiInput.batchSize, 5, 40, current.ai.batchSize),
        temperature:
          typeof aiInput.temperature === 'number'
            ? Math.min(1.5, Math.max(0, aiInput.temperature))
            : current.ai.temperature,
      },
      sync: {
        chunkSize: clamp(syncInput.chunkSize, 5, 100, current.sync.chunkSize),
        throttleMs: clamp(syncInput.throttleMs, 200, 10_000, current.sync.throttleMs),
        maxRetries: clamp(syncInput.maxRetries, 0, 5, current.sync.maxRetries),
      },
      review: {
        lastfmApiKey: keepIfBlank(reviewInput.lastfmApiKey, current.review.lastfmApiKey),
        searchProvider: (['none', 'tavily', 'serper'] as const).includes(
          reviewInput.searchProvider as never,
        )
          ? (reviewInput.searchProvider as Settings['review']['searchProvider'])
          : current.review.searchProvider,
        searchApiKey: keepIfBlank(reviewInput.searchApiKey, current.review.searchApiKey),
        timeoutMs: clamp(reviewInput.timeoutMs, 2000, 30_000, current.review.timeoutMs),
      },
    };

    await saveSettings(next);
    return ok(maskSettings(next));
  });

  app.delete('/api/settings/apikey', async () => {
    const current = await loadSettings();
    const next = { ...current, ai: { ...current.ai, apiKey: '' } };
    await saveSettings(next);
    return ok(maskSettings(next));
  });

  app.post('/api/settings/test-ai', async () => {
    const settings = await loadSettings();
    return ok(await probe(settings.ai));
  });

  app.get('/api/maintenance/snapshots', async () => ok(await listSnapshots()));
  app.post('/api/maintenance/snapshot', async () => ok({ name: await snapshotLibrary('manual') }));
  app.post<{ Body: { name: string } }>('/api/maintenance/restore', async (request, reply) => {
    if ((await journal.list()).some((j) => j.state === 'running')) return reply.code(409).send({ message: '请先停止正在运行的任务' });
    const state = await library.restore(request.body?.name);
    return ok({ songs: state.songs, stats: computeStats(state.songs) });
  });
  app.post('/api/songs/undo', async () => {
    const state = await library.undo(); return ok({ songs: state.songs, stats: computeStats(state.songs) });
  });
  app.get('/api/jobs', async () => ok(await journal.list()));
  app.post<{ Params: { id: string } }>('/api/jobs/:id/resume', async (request, reply) => {
    const job = (await journal.list()).find((j) => j.id === request.params.id);
    if (!job || job.kind === 'sync') return reply.code(400).send({ message: '同步任务请重新预览后继续' });
    if (job.kind === 'evaluation') return ok(await evaluation.start(await loadSettings(), 'model', {}, job.id));
    const wanted = new Set(job.items.filter((i) => !['done', 'no_signal', 'skipped'].includes(i.state)).map((i) => i.id));
    for (const song of await library.songs()) if (wanted.has(song.id) && (job.kind === 'ai' ? song.analysisTaskId === job.id : song.reviewTaskId === job.id)) {
      wanted.delete(song.id);
      await journal.item(job.id, song.id, song.reviewOutcome === 'no_signal' && job.kind === 'review' ? 'no_signal' : 'done');
    }
    const songs = (await library.songs()).filter((s) => wanted.has(s.id) && !s.humanReviewed && s.analysisSource !== 'manual');
    const available = new Set(songs.map((s) => s.id));
    for (const id of wanted) if (!available.has(id)) await journal.item(job.id, id, 'skipped', '已人工确认或已移除');
    if (!songs.length) { await journal.finish(job.id, 'done', '没有需要继续的曲目'); return ok({ started: false }); }
    const settings = await loadSettings();
    if (!settings.ai.apiKey.trim()) return reply.code(400).send({ message: '请先配置 AI 接口' });
    await launchAnalysis(job.kind, songs, settings, job.id);
    return ok({ started: true });
  });
  app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', async (request) => {
    const job = (await journal.list()).find((j) => j.id === request.params.id);
    if (job?.state === 'running') {
      if (job.kind === 'ai') taggingJob.cancel();
      else if (job.kind === 'review') webReviewJob.cancel();
      else if (job.kind === 'evaluation') evaluation.cancel();
      else syncRunner.cancel();
    }
    return ok({ requested: true });
  });

  app.get('/api/evaluation', async () => ok(await evaluation.data()));
  app.post<{ Body: { count?: number } }>('/api/evaluation/sample', async (request) => ok(await evaluation.sample(request.body?.count ?? 75)));
  app.put<{ Body: { items: Array<{ id: string; expected: TargetPlaylist[] }> } }>('/api/evaluation/labels', async (request) => ok(await evaluation.labels(request.body?.items)));
  app.post<{ Body: { mode?: 'snapshot' | 'model'; inputPrice?: number; outputPrice?: number } }>('/api/evaluation/run', async (request, reply) => {
    const body = request.body ?? {};
    if (body.mode !== 'snapshot' && body.mode !== 'model') return reply.code(400).send({ message: '请选择评估当前结果或使用模型评测' });
    for (const price of [body.inputPrice, body.outputPrice]) if (price !== undefined && (!Number.isFinite(price) || price < 0)) return reply.code(400).send({ message: '单价必须为非负数字' });
    return ok(await evaluation.start(await loadSettings(), body.mode, body));
  });

  // ---------------- 数据维护 ----------------
  app.post('/api/maintenance/reset-mock', async (_request, reply) => {
    if ((await library.songs()).some((s) => !s.id.startsWith('mock-')) && process.env.MUSICMANAGE_ALLOW_RESET !== '1') return reply.code(403).send({ message: '真实曲库不允许重置为示例，请使用隔离实例' });
    const state = await library.resetToMock();
    return ok({ songs: state.songs, stats: computeStats(state.songs) });
  });

  app.post('/api/maintenance/clear', async () => {
    const state = await library.clear();
    return ok({ songs: state.songs, stats: computeStats(state.songs) });
  });
}
