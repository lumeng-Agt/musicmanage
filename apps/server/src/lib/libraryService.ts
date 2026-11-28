import {
  computeStats,
  dedupeKey,
  importSongs,
  isMappable,
  mapScene,
  recordingKey,
  SCENE_BY_ID,
  toSongItem,
  type LibraryState,
  type PlatformPlaylist,
  type ReviewEvidence,
  type SongItem,
  type SyncPlan,
  type SyncPlanEntry,
  type TargetPlaylist,
} from '@musicmanage/shared';
import type { TagResult } from '../ai/prompt.js';
import { loadLibrary, saveLibrary, snapshotLibrary, restoreSnapshot, readData, writeData, hasLibraryFile, loadSettings } from '../store/jsonStore.js';
import { randomUUID } from 'node:crypto';
import { MOCK_PLAYLISTS, MOCK_TRACKS } from '../mock/tracks.js';

/**
 * 歌单库服务：所有写操作都经过这里，保证
 * 1) 单进程内状态一致；2) 每次变更都落盘；3) 去重口径统一。
 */
export class LibraryService {
  private state: LibraryState | null = null;
  private loading: Promise<LibraryState> | null = null;
  private writes: Promise<unknown> = Promise.resolve();

  private mutate<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work, work);
    this.writes = next.catch(() => undefined);
    return next;
  }

  async get(): Promise<LibraryState> {
    if (this.state) return this.state;
    if (!this.loading) {
      this.loading = loadLibrary().then((loaded) => {
        this.state = loaded;
        this.loading = null;
        return loaded;
      }).catch((error) => { this.loading = null; throw error; });
    }
    return this.loading;
  }

  private async commit(next: LibraryState): Promise<LibraryState> {
    const saved = { ...next, updatedAt: new Date().toISOString() };
    await saveLibrary(saved);
    this.state = saved;
    return next;
  }

  async songs(): Promise<SongItem[]> {
    return (await this.get()).songs;
  }

  /** 首次启动（空库）时灌入 20 首 Mock，方便无账号调试 */
  async ensureSeeded(): Promise<{ seeded: boolean; count: number }> {
    return this.mutate(async () => {
      const state = await this.get();
      if (state.songs.length > 0 || hasLibraryFile()) return { seeded: false, count: state.songs.length };
      const next: LibraryState = {
        ...state,
        songs: MOCK_TRACKS.map((t) => ({ ...t })),
        sourcePlaylists: MOCK_PLAYLISTS.map((p) => ({ ...p })),
      };
      await this.commit(next);
      return { seeded: true, count: next.songs.length };
    });
  }

  async resetToMock(): Promise<LibraryState> {
    return this.mutate(async () => {
      const state = await this.get();
      await snapshotLibrary('before-reset');
      await writeData('undo.json', []);
      return this.commit({
        ...state,
        songs: MOCK_TRACKS.map((t) => ({ ...t })),
        sourcePlaylists: MOCK_PLAYLISTS.map((p) => ({ ...p })),
        updatedAt: new Date().toISOString(),
    });
    });
  }

  async clear(): Promise<LibraryState> {
    return this.mutate(async () => {
      const state = await this.get();
      await snapshotLibrary('before-clear');
      await writeData('undo.json', []);
      return this.commit({ ...state, songs: [], sourcePlaylists: [], updatedAt: new Date().toISOString() });
    });
  }

  /**
   * 导入：同一平台内按 platformTrackId（或 歌名+歌手 归一化）去重。
   * 已存在的曲目不会被覆盖，避免导入把 Phase 2 的 AI 结果冲掉。
   */
  async import(
    raw: string,
    format: 'auto' | 'text' | 'csv' | 'json',
    platform: SongItem['platform'],
  ) {
    return this.mutate(async () => {
      const state = await this.get();
      const parsed = importSongs(raw, format, { platform });
      const existing = new Set(state.songs.map((s) => dedupeKey(s)));

      const added: SongItem[] = [];
      let duplicates = 0;
      for (const song of parsed.added) {
        const key = dedupeKey(song);
        if (existing.has(key)) {
          duplicates += 1;
          continue;
        }
        existing.add(key);
        added.push(song);
      }

      if (added.length > 0) {
        await this.commit({
          ...state,
          songs: [...state.songs, ...added],
          updatedAt: new Date().toISOString(),
        });
      }

      return { added, duplicates, invalidLines: parsed.invalidLines };
    });
  }

  async addSongs(songs: SongItem[]): Promise<SongItem[]> {
    return this.mutate(async () => {
      const state = await this.get();
      const existing = new Set(state.songs.map((s) => dedupeKey(s)));
      const added: SongItem[] = [];
      for (const song of songs) {
        const key = dedupeKey(song);
        if (existing.has(key)) continue;
        existing.add(key);
        added.push(song);
      }
      if (added.length === 0) return [];
      await this.commit({ ...state, songs: [...state.songs, ...added] });
      return added;
    });
  }

  async createSong(input: Partial<SongItem> & { title: string; artist: string }): Promise<SongItem> {
    return this.mutate(async () => {
      const state = await this.get();
      const song = toSongItem(
        {
          title: input.title,
          artist: input.artist,
          album: input.album,
          platformTrackId: input.platformTrackId,
        },
        { platform: input.platform ?? 'manual' },
      );
      if (input.status) song.status = input.status;
      if (typeof input.energy === 'number') song.energy = input.energy;
      if (input.vocal_density) song.vocal_density = input.vocal_density;
      if (input.language) song.language = input.language;
      if (input.target_playlist) song.target_playlist = input.target_playlist;
      await this.commit({ ...state, songs: [...state.songs, song] });
      return song;
    });
  }

  /**
   * 人工改判：用户手改优先级最高。
   * - `target_playlist: null` 表示清空归类，交回规则/AI
   * - 改判后标记 analysisSource='manual'，Phase 2 批量重跑默认会跳过人工结果
   */
  async updateSong(
    id: string,
    patch: Partial<SongItem> & { target_playlist?: TargetPlaylist | null },
  ): Promise<SongItem | null> {
    return this.mutate(async () => {
      const state = await this.get();
      const index = state.songs.findIndex((s) => s.id === id);
      if (index === -1) return null;

      const current = state.songs[index];
      const next: SongItem = { ...current };

      if ('title' in patch && patch.title) next.title = patch.title;
      if ('artist' in patch && patch.artist) next.artist = patch.artist;
      if ('album' in patch) next.album = patch.album;
      if ('acousticId' in patch) next.acousticId = patch.acousticId?.trim() || undefined;
      if ('energy' in patch) next.energy = patch.energy;
      if ('vocal_density' in patch) next.vocal_density = patch.vocal_density;
      if ('language' in patch) next.language = patch.language;
      if ('bpm_feel' in patch) next.bpm_feel = patch.bpm_feel;
      if ('mood' in patch) next.mood = patch.mood;
      if ('sub_genre' in patch) next.sub_genre = patch.sub_genre;
      if ('is_experimental' in patch) next.is_experimental = patch.is_experimental;
      if ('confidence' in patch) next.confidence = patch.confidence;
      if ('reason' in patch) next.reason = patch.reason;
      if ('status' in patch && patch.status) next.status = patch.status;

      if (patch.target_playlist === null) {
        delete next.target_playlist;
      } else if (patch.target_playlist) {
        next.target_playlist = patch.target_playlist;
      }

      const touchedAssignment =
        'target_playlist' in patch ||
        'energy' in patch ||
        'vocal_density' in patch ||
        'is_experimental' in patch;
      if (touchedAssignment) {
        next.analysisSource = 'manual';
        next.analyzedAt = new Date().toISOString();
        // 人工介入过的曲目不再是 error 态
        if (next.status === 'error') next.status = 'done';
        // 人工确认独立记录，不篡改模型对证据的置信度。
        next.humanReviewed = true;
        next.assignmentLocked = true;
      }

      if ('humanReviewed' in patch) next.humanReviewed = patch.humanReviewed === true;
      if ('assignmentLocked' in patch) next.assignmentLocked = patch.assignmentLocked === true;
      if ('personalTags' in patch) next.personalTags = [...new Set((patch.personalTags ?? []).filter((t) => typeof t === 'string').map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
      const key = (touchedAssignment || 'humanReviewed' in patch || 'assignmentLocked' in patch) ? recordingKey(current) : null;
      const affected = state.songs.filter((s) => s.id === id || (key && recordingKey(s) === key));
      const fields = [...new Set([...Object.keys(patch), ...(touchedAssignment ? ['analysisSource', 'analyzedAt', 'status', 'humanReviewed', 'assignmentLocked'] : [])])] as Array<keyof SongItem>;
      await this.recordUndo(affected, fields);
      const songs = state.songs.map((s) => {
        if (s.id === id) return next;
        if (!key || recordingKey(s) !== key) return s;
        const sibling = { ...s };
        for (const field of fields) {
          if (field in next) Object.assign(sibling, { [field]: next[field] });
          else delete sibling[field];
        }
        return sibling;
      });
      await this.commit({ ...state, songs });
      return next;
    });
  }

  async updateMany(
    ids: string[],
    patch: Partial<SongItem> & { target_playlist?: TargetPlaylist | null },
  ): Promise<{ updated: number }> {
    return this.mutate(async () => {
      const state = await this.get();
      const idSet = new Set(ids);
      let updated = 0;
      const songs = state.songs.map((song) => {
        if (!idSet.has(song.id)) return song;
        updated += 1;
        const next: SongItem = { ...song };
        if (patch.target_playlist === null) delete next.target_playlist;
        else if (patch.target_playlist) next.target_playlist = patch.target_playlist;
        if ('energy' in patch) next.energy = patch.energy;
        if ('vocal_density' in patch) next.vocal_density = patch.vocal_density;
        if ('is_experimental' in patch) next.is_experimental = patch.is_experimental;
        next.analysisSource = 'manual';
        next.analyzedAt = new Date().toISOString();
        // 批量改判仅确认并锁定归属。
        next.humanReviewed = true;
        next.assignmentLocked = true;
        if (next.status === 'error') next.status = 'done';
        return next;
    });
    if (updated > 0) { await this.recordUndo(state.songs.filter((s) => idSet.has(s.id)), ['target_playlist', 'energy', 'vocal_density', 'is_experimental', 'analysisSource', 'analyzedAt', 'status', 'humanReviewed', 'assignmentLocked']); await this.commit({ ...state, songs }); }
    return { updated };
    });
  }

  async deleteSongs(ids: string[]): Promise<{ deleted: number }> {
    return this.mutate(async () => {
      const state = await this.get();
      const idSet = new Set(ids);
      const songs = state.songs.filter((s) => !idSet.has(s.id));
      const deleted = state.songs.length - songs.length;
      if (deleted > 0) { await snapshotLibrary('before-remove'); await this.recordUndo(state.songs.filter((s) => idSet.has(s.id))); await this.commit({ ...state, songs }); }
      return { deleted };
    });
  }

  /** 按确定性规则重算未锁定的归类，保留人工确认结果 */
  async remapAll(): Promise<{ remapped: number; skipped: number }> {
    return this.mutate(async () => {
      const state = await this.get();
      await snapshotLibrary('before-remap');
      const preferences = (await loadSettings()).preferences;
      let remapped = 0;
      let skipped = 0;
      const songs = state.songs.map((song) => {
        if (song.assignmentLocked ?? song.analysisSource === 'manual') { skipped += 1; return song; }
        if (!isMappable(song) && song.is_experimental !== true) {
          skipped += 1;
          return song;
        }
        const target = mapScene(song, preferences);
        if (song.target_playlist === target) return song;
        remapped += 1;
        return { ...song, target_playlist: target };
    });
    if (remapped > 0) await this.commit({ ...state, songs });
    return { remapped, skipped };
    });
  }

  /**
   * Phase 2 打标写回：只写听感字段，归类由确定性规则算，AI 不参与归属决策。
   * 因此无论模型输出什么都污染不到歌单划分。
   */
  async applyTag(id: string, tag: TagResult, overwriteManual = false, taskId?: string): Promise<SongItem | null> {
    return this.mutate(async () => {
      const state = await this.get();
      const index = state.songs.findIndex((s) => s.id === id);
      if (index === -1) return null;

      const current = state.songs[index];
      if (!overwriteManual && (current.humanReviewed || current.analysisSource === 'manual')) return current;
      const next: SongItem = {
        ...current,
        language: tag.language,
        vocal_density: tag.vocal_density,
        energy: tag.energy,
        bpm_feel: tag.bpm_feel,
        mood: tag.mood,
        sub_genre: tag.sub_genre,
        is_experimental: tag.is_experimental,
        confidence: tag.confidence,
        reason: tag.reason,
        status: 'done',
        analysisSource: 'ai',
        analysisTaskId: taskId,
        analyzedAt: new Date().toISOString(),
      };
      delete next.errorMessage;
      // 未锁定的归类由规则决定；人工锁定优先
      next.target_playlist = current.assignmentLocked ? current.target_playlist : mapScene(next, (await loadSettings()).preferences);

      const songs = [...state.songs];
      songs[index] = next;
      await this.commit({ ...state, songs });
      return next;
    });
  }

  /**
   * Phase 2.5 复核写回：标签字段与 applyTag 一致，额外记录证据快照。
   *
   * 关键约束与 Phase 2 相同：**归类仍由 mapScene 计算**，
   * 模型只提供听感字段，无法决定歌单归属。
   */
  async applyReview(
    id: string,
    payload: { tag: TagResult; evidence: ReviewEvidence; taskId?: string },
  ): Promise<SongItem | null> {
    return this.mutate(async () => {
      const state = await this.get();
      const index = state.songs.findIndex((s) => s.id === id);
      if (index === -1) return null;

      const current = state.songs[index];
      // 人工复核过的曲目不允许被联网复核覆盖，这是硬保护
      if (current.humanReviewed || current.analysisSource === 'manual') return current;

      const { tag, evidence } = payload;
      const next: SongItem = {
        ...current,
        language: tag.language,
        vocal_density: tag.vocal_density,
        energy: tag.energy,
        bpm_feel: tag.bpm_feel,
        mood: tag.mood,
        sub_genre: tag.sub_genre,
        is_experimental: tag.is_experimental,
        confidence: tag.confidence,
        reason: tag.reason,
        status: 'done',
        analysisSource: 'ai_web',
        analyzedAt: new Date().toISOString(),
        evidence,
        acoustics: evidence.acoustics ?? current.acoustics,
        webReviewed: true,
        reviewOutcome: 'updated',
        reviewTaskId: payload.taskId,
        reviewError: undefined,
      };
      delete next.errorMessage;
      next.target_playlist = current.assignmentLocked ? current.target_playlist : mapScene(next, (await loadSettings()).preferences);

      const songs = [...state.songs];
      songs[index] = next;
      await this.commit({ ...state, songs });
      return next;
    });
  }

  /**
   * 标记「已复核但无有效情报」。
   *
   * 采集不到任何外部信号时不该改标签（会让模型零信息乱猜），
   * 但用户需要知道「这首已经查过了，确实查不到」，
   * 否则下次一键复核还会把它算进去，反复浪费时间。
   */
  async markReviewedNoSignal(id: string, evidence: ReviewEvidence, taskId?: string): Promise<SongItem | null> {
    return this.mutate(async () => {
      const state = await this.get();
      const index = state.songs.findIndex((s) => s.id === id);
      if (index === -1) return null;

      const current = state.songs[index];
      if (current.humanReviewed || current.analysisSource === 'manual') return current;

      const next: SongItem = {
        ...current,
        evidence,
        webReviewed: true,
        reviewOutcome: 'no_signal',
        reviewTaskId: taskId,
        reviewError: undefined,
      };

      const songs = [...state.songs];
      songs[index] = next;
      await this.commit({ ...state, songs });
      return next;
    });
  }

  /** 待联网复核的曲目：低置信度且尚未复核过、未被人工改判 */
  async webReviewCandidates(): Promise<SongItem[]> {
    const songs = await this.songs();
    return songs.filter(
      (song) =>
        song.confidence === 'low' &&
        !song.humanReviewed &&
        (!song.webReviewed || song.reviewOutcome === 'failed' || song.reviewOutcome === 'invalid') &&
        song.analysisSource !== 'manual',
    );
  }

  /** 打标候选：默认跳过人工结果与实际不需要重跑的曲目 */
  async taggingCandidates(
    options: { songIds?: string[]; overwriteManual?: boolean; onlyPending?: boolean } = {},
  ): Promise<{ candidates: SongItem[]; skipped: number }> {
    const songs = await this.songs();
    const wanted = options.songIds ? new Set(options.songIds) : null;
    const candidates: SongItem[] = [];
    let skipped = 0;

    for (const song of songs) {
      if (wanted && !wanted.has(song.id)) {
        skipped += 1;
        continue;
      }
      // 人工复核过的结果默认不被覆盖
      if (!options.overwriteManual && (song.humanReviewed || song.assignmentLocked || song.analysisSource === 'manual')) {
        skipped += 1;
        continue;
      }
      if (options.onlyPending && song.status === 'done') {
        skipped += 1;
        continue;
      }
      candidates.push(song);
    }

    return { candidates, skipped };
  }

  /** 按平台歌曲 ID 合并平台数据，保留已有分析与人工结果 */
  async replaceFromPlatform(
    songs: SongItem[],
    playlists: PlatformPlaylist[],
  ): Promise<{ total: number }> {
    return this.mutate(async () => {
      const state = await this.get();
      await snapshotLibrary('before-pull');
      const batchId = randomUUID();
      const addedIds: string[] = [];
      const merged = new Map(state.songs.filter((s) => s.analysisSource !== 'mock').map((s) => [dedupeKey(s), s]));
      for (const incoming of songs) {
        const key = dedupeKey(incoming);
        const previous = merged.get(key);
        if (!previous) addedIds.push(incoming.id);
        merged.set(key, previous ? { ...incoming, ...previous, title: incoming.title, artist: incoming.artist, album: incoming.album ?? previous.album } : { ...incoming, pullBatchId: batchId });
      }
      const mergedPlaylists = new Map(state.sourcePlaylists.filter((p) => !p.id.startsWith('mock-')).map((p) => [`${p.platform}:${p.id}`, p]));
      for (const playlist of playlists) mergedPlaylists.set(`${playlist.platform}:${playlist.id}`, playlist);
      await this.commit({
        ...state,
        songs: [...merged.values()],
        lastPull: { id: batchId, at: new Date().toISOString(), addedIds, fetched: songs.length },
        sourcePlaylists: [...mergedPlaylists.values()],
        updatedAt: new Date().toISOString(),
    });
    return { total: merged.size };
    });
  }

  /** 记录已同步的曲目：标记 status 与同步时间，供增量同步判断 */
  async markSynced(ids: string[]): Promise<void> {
    return this.mutate(async () => {
      const state = await this.get();
      const idSet = new Set(ids);
      const now = new Date().toISOString();
      const songs = state.songs.map((song) =>
        idSet.has(song.id) ? { ...song, status: 'done' as const, analyzedAt: song.analyzedAt ?? now } : song,
      );
      await this.commit({ ...state, songs });
    });
  }

  async recordSync(ids: string[], receipt: NonNullable<SongItem['syncReceipts']>[number]): Promise<void> {
    return this.mutate(async () => {
      const state = await this.get(); const wanted = new Set(ids); let changed = false;
      const songs = state.songs.map((song) => {
        if (!wanted.has(song.id) || song.platform !== receipt.platform) return song;
        const old = song.syncReceipts ?? [];
        const same = (r: typeof receipt) => r.platform === receipt.platform && r.accountId === receipt.accountId && r.scene === receipt.scene;
        const existing = old.find(same);
        if (existing && existing.syncedAt >= receipt.syncedAt) return song;
        changed = true;
        return { ...song, syncReceipts: [...old.filter((r) => !same(r)), receipt] };
      });
      if (changed) await this.commit({ ...state, songs });
    });
  }

  async setPlaylists(playlists: PlatformPlaylist[]): Promise<void> {
    return this.mutate(async () => {
      const state = await this.get();
      await this.commit({ ...state, sourcePlaylists: playlists });
    });
  }

  async stats() {
    return computeStats(await this.songs());
  }

  /**
   * Dry Run：只生成计划，不触达平台。
   * 无 platformTrackId 的曲目会被明确跳过并在前端列出原因。
   */
  async buildPlan(onlyScenes?: TargetPlaylist[], platform?: 'netease' | 'qq'): Promise<SyncPlan> {
    const songs = await this.songs();
    const skipped: SyncPlan['skipped'] = [];
    const byScene = new Map<TargetPlaylist, SyncPlanEntry>();

    for (const song of songs) {
      if (platform && song.platform !== platform) {
        skipped.push({ id: song.id, title: song.title, artist: song.artist, reason: '来源平台不同，需先确认对应版本' });
        continue;
      }
      const scene = song.target_playlist;
      if (!scene) {
        skipped.push({
          id: song.id,
          title: song.title,
          artist: song.artist,
          reason: '尚未归类',
        });
        continue;
      }
      if (onlyScenes && onlyScenes.length > 0 && !onlyScenes.includes(scene)) continue;
      if (!song.platformTrackId) {
        skipped.push({
          id: song.id,
          title: song.title,
          artist: song.artist,
          reason: '缺少平台歌曲 ID，无法写回',
        });
        continue;
      }
      const entry = byScene.get(scene) ?? {
        playlist: scene,
        playlistName: SCENE_BY_ID[scene].zh,
        tracks: [],
      };
      entry.tracks.push({
        id: song.id,
        title: song.title,
        artist: song.artist,
        platformTrackId: song.platformTrackId,
      });
      byScene.set(scene, entry);
    }

    const willCreate = [...byScene.values()].filter((entry) => entry.tracks.length > 0);
    return {
      totalTracks: willCreate.reduce((sum, entry) => sum + entry.tracks.length, 0),
      willCreate,
      skipped,
      guardrails: [
        '只新建歌单并添加曲目，不会删除、清空或覆盖任何原歌单',
        '每批 30 首，批间隔 1000ms，避免触发平台风控',
        '单批失败只重试该批，已写入的曲目不会重复添加',
      ],
    };
  }

  private async recordUndo(songs: SongItem[], fields?: Array<keyof SongItem>): Promise<void> {
    const history = await readData<Array<{ id: string; songs: SongItem[]; fields?: Array<keyof SongItem> }>>('undo.json', []);
    await writeData('undo.json', [...history, { id: randomUUID(), songs, fields }].slice(-30));
  }

  async undo(): Promise<LibraryState> {
    return this.mutate(async () => {
      const state = await this.get();
      const history = await readData<Array<{ id: string; songs: SongItem[]; fields?: Array<keyof SongItem> }>>('undo.json', []);
      const last = history.pop();
      if (!last) throw new Error('没有可撤销的人工操作');
      const old = new Map(last.songs.map((s) => [s.id, s]));
      const songs = state.songs.map((s) => {
        const restored = old.get(s.id); old.delete(s.id);
        if (!restored) return s;
        if (!last.fields) return restored;
        const copy = { ...s };
        for (const field of last.fields) {
          if (field in restored) Object.assign(copy, { [field]: restored[field] });
          else delete (copy as unknown as Record<string, unknown>)[field];
        }
        return copy;
    });
      if (!last.fields) songs.push(...old.values());
    await this.commit({ ...state, songs });
    await writeData('undo.json', history);
    return (await this.get());
    });
  }

  async restore(name: string): Promise<LibraryState> {
    return this.mutate(async () => {
      const restored = await restoreSnapshot(name);
      this.state = null; this.loading = null;
      await writeData('undo.json', []);
      return restored;
    });
  }

  async markReviewFailed(id: string, message: string, evidence?: ReviewEvidence): Promise<void> {
    return this.mutate(async () => {
      const state = await this.get();
      await this.commit({ ...state, songs: state.songs.map((s) => s.id !== id || s.humanReviewed ? s : {
        ...s, evidence: evidence ?? s.evidence, reviewOutcome: message.includes('校验') ? 'invalid' : 'failed', reviewError: message,
      }) });
    });
  }
  async linkRecordings(ids: string[], unlink = false): Promise<void> {
    return this.mutate(async () => {
      const state = await this.get(); const selected = state.songs.filter((s) => ids.includes(s.id));
      if (!selected.length || (!unlink && selected.length < 2)) throw new Error('请至少选择两首曲目');
      await snapshotLibrary('before-link');
      const group = unlink ? undefined : randomUUID();
      await this.commit({ ...state, songs: state.songs.map((s) => ids.includes(s.id) ? { ...s, recordingGroup: group, separateRecording: unlink } : s) });
    });
  }
  async saveAcoustics(id: string, acoustics: SongItem['acoustics']): Promise<void> {
    return this.mutate(async () => { const state = await this.get(); await this.commit({ ...state, songs: state.songs.map((s) => s.id === id ? { ...s, acoustics } : s) }); });
  }

}

export const library = new LibraryService();
