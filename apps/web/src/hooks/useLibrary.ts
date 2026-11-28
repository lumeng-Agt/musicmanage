import { recordingKey } from '@musicmanage/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LibraryState, LibraryStats, SongItem, TargetPlaylist } from '@musicmanage/shared';
import {
  api,
  ApiError,
  subscribeSse,
  type MaskedSettings,
  type PlatformSummary,
  type ReviewCandidates,
  type ReviewProgress,
  type TaggingProgress,
} from '@/lib/api';

export type ConnectionState = 'loading' | 'ready' | 'offline';

export interface Toast {
  id: number;
  tone: 'success' | 'error' | 'info';
  title: string;
  detail?: string;
}

let toastSeq = 0;

/**
 * 全局状态入口：曲目、统计、设置一次性拉取，后续所有写操作都在本地乐观更新后回填。
 * Phase 1 数据量小，不做分页；Phase 2+ 若上万首再换增量方案。
 */
export function useLibrary() {
  const [lastPull, setLastPull] = useState<LibraryState['lastPull']>();
  const [songs, setSongs] = useState<SongItem[]>([]);
  const [stats, setStats] = useState<LibraryStats | null>(null);
  const [settings, setSettings] = useState<MaskedSettings | null>(null);
  const [platforms, setPlatforms] = useState<PlatformSummary[]>([]);
  const [state, setState] = useState<ConnectionState>('loading');
  const [error, setError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [tagging, setTagging] = useState<TaggingProgress | null>(null);
  const [reviewing, setReviewing] = useState<ReviewProgress | null>(null);
  const [reviewInfo, setReviewInfo] = useState<ReviewCandidates | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const pushToast = useCallback((toast: Omit<Toast, 'id'>) => {
    toastSeq += 1;
    const id = toastSeq;
    setToasts((prev) => [...prev, { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4600);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const load = useCallback(async () => {
    setState('loading');
    try {
      const [library, settingsData, platformData] = await Promise.all([
        api.songs(),
        api.settings().catch(() => null),
        api.platforms().catch(() => []),
      ]);
      if (!mounted.current) return;
      setSongs(library.songs);
      setLastPull(library.lastPull);
      setStats(library.stats);
      setSettings(settingsData);
      setPlatforms(platformData);
      setError(null);
      setState('ready');
    } catch (err) {
      if (!mounted.current) return;
      setError(err instanceof ApiError ? err.message : '加载失败');
      setState('offline');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(async () => {
    try {
      const library = await api.songs();
      if (!mounted.current) return;
      setSongs(library.songs);
      setLastPull(library.lastPull);
      setStats(library.stats);
    } catch (err) {
      pushToast({ tone: 'error', title: '刷新失败', detail: (err as Error).message });
    }
  }, [pushToast]);

  /** 手改归类：先乐观更新，失败回滚 */
  const assign = useCallback(
    async (ids: string[], target: TargetPlaylist | null) => {
      if (ids.length === 0) return;
      const keys = new Set(songs.filter((s) => ids.includes(s.id)).map(recordingKey).filter(Boolean));
      ids = songs.filter((s) => ids.includes(s.id) || (recordingKey(s) && keys.has(recordingKey(s)))).map((s) => s.id);
      const snapshot = songs;
      setSongs((prev) =>
        prev.map((song) =>
          ids.includes(song.id)
            ? { ...song, target_playlist: target ?? undefined, analysisSource: 'manual' }
            : song,
        ),
      );
      try {
        if (ids.length === 1) {
          const updated = await api.updateSong(ids[0], { target_playlist: target });
          setSongs((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        } else {
          await api.bulkUpdate(ids, { target_playlist: target });
        }
        await refresh();
      } catch (err) {
        setSongs(snapshot);
        pushToast({ tone: 'error', title: '改判失败', detail: (err as Error).message });
      }
    },
    [songs, refresh, pushToast],
  );

  const patchSong = useCallback(
    async (id: string, patch: Partial<SongItem>) => {
      try {
        const updated = await api.updateSong(id, patch);
        setSongs((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        await refresh();
        return updated;
      } catch (err) {
        pushToast({ tone: 'error', title: '保存失败', detail: (err as Error).message });
        return null;
      }
    },
    [refresh, pushToast],
  );

  const removeSongs = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      try {
        const result = await api.deleteSongs(ids);
        await refresh();
        pushToast({ tone: 'success', title: `已移除 ${result.deleted} 首` });
      } catch (err) {
        pushToast({ tone: 'error', title: '移除失败', detail: (err as Error).message });
      }
    },
    [refresh, pushToast],
  );

  const runImport = useCallback(
    async (content: string, format: 'auto' | 'text' | 'csv' | 'json', platform: SongItem['platform']) => {
      setBusy('import');
      try {
        const result = await api.import({ content, format, platform });
        if (mounted.current) {
          setSongs(result.songs);
          setStats(result.stats);
        }
        return result;
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const remap = useCallback(async () => {
    setBusy('remap');
    try {
      const result = await api.remap();
      if (mounted.current) {
        setSongs(result.songs);
        setStats(result.stats);
      }
      pushToast({
        tone: 'success',
        title: `已按规则重算 ${result.remapped} 首`,
        detail: result.skipped > 0 ? `${result.skipped} 首缺少听感字段，跳过` : undefined,
      });
      return result;
    } catch (err) {
      pushToast({ tone: 'error', title: '重算失败', detail: (err as Error).message });
      return null;
    } finally {
      setBusy(null);
    }
  }, [pushToast]);

  const resetMock = useCallback(async () => {
    setBusy('reset');
    try {
      const result = await api.resetMock();
      if (mounted.current) {
        setSongs(result.songs);
        setStats(result.stats);
      }
      pushToast({ tone: 'success', title: '已恢复 20 首 Mock 数据' });
    } catch (err) {
      pushToast({ tone: 'error', title: '恢复失败', detail: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }, [pushToast]);

  const clearLibrary = useCallback(async () => {
    setBusy('clear');
    try {
      const result = await api.clearLibrary();
      if (mounted.current) {
        setSongs(result.songs);
        setStats(result.stats);
      }
      pushToast({ tone: 'info', title: '歌单库已清空' });
    } catch (err) {
      pushToast({ tone: 'error', title: '清空失败', detail: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }, [pushToast]);

  const saveSettings = useCallback(
    async (body: unknown) => {
      const next = await api.saveSettings(body);
      setSettings(next);
      return next;
    },
    [],
  );

  // ---------------- Phase 2：AI 打标 ----------------

  /** 订阅打标进度；任务结束自动刷新曲库（AI 结果已落库） */
  useEffect(() => {
    if (state !== 'ready') return;
    let lastState: string | null = null;
    const unsubscribe = subscribeSse<TaggingProgress>('/ai/stream', (progress) => {
      if (!mounted.current) return;
      setTagging(progress);
      const finished =
        progress.state === 'done' ||
        progress.state === 'failed' ||
        progress.state === 'cancelled';
      // 只在「运行 → 结束」这一刻刷新一次，避免每批都全量拉取
      if (finished && lastState === 'running') {
        void refresh();
        if (progress.state === 'done') {
          pushToast({
            tone: 'success',
            title: `AI 解析完成：${progress.succeeded} 首`,
            detail: progress.failed > 0 ? `${progress.failed} 首未通过校验` : undefined,
          });
        } else if (progress.state === 'failed') {
          pushToast({ tone: 'error', title: 'AI 解析中断', detail: progress.message });
        }
      }
      lastState = progress.state;
    });
    return unsubscribe;
  }, [state, refresh, pushToast]);

  const runTagging = useCallback(
    async (options: { onlyPending?: boolean; overwriteManual?: boolean; songIds?: string[] } = {}) => {
      try {
        const result = await api.aiRun(options);
        if (!result.started) {
          pushToast({ tone: 'info', title: result.message ?? '没有需要分析的曲目' });
          return;
        }
        pushToast({
          tone: 'info',
          title: `开始解析 ${result.queued} 首`,
          detail: result.skipped ? `跳过 ${result.skipped} 首（人工改判 / 已完成）` : undefined,
        });
      } catch (err) {
        const message = (err as Error).message;
        pushToast({
          tone: 'error',
          title: '无法开始 AI 解析',
          detail: message.includes('API Key') ? '请先在设置页配置 AI 接口' : message,
        });
      }
    },
    [pushToast],
  );

  const cancelTagging = useCallback(async () => {
    try {
      await api.aiCancel();
      pushToast({ tone: 'info', title: '已请求停止 AI 解析' });
    } catch (err) {
      pushToast({ tone: 'error', title: '停止失败', detail: (err as Error).message });
    }
  }, [pushToast]);

  // ---------------- Phase 2.5：低置信度联网复核 ----------------

  /** 拉取待复核概览（数量 + 各情报源配置状态） */
  const refreshReviewInfo = useCallback(async () => {
    try {
      const info = await api.reviewCandidates();
      if (mounted.current) setReviewInfo(info);
    } catch {
      // 概览失败不影响主流程，按钮会退化为不可用
      if (mounted.current) setReviewInfo(null);
    }
  }, []);

  useEffect(() => {
    if (state !== 'ready') return;
    void refreshReviewInfo();
  }, [state, settings, songs, refreshReviewInfo]);

  /** 订阅复核进度；结束后刷新曲库（证据已落库） */
  useEffect(() => {
    if (state !== 'ready') return;
    let lastState: string | null = null;
    const unsubscribe = subscribeSse<ReviewProgress>('/review/stream', (progress) => {
      if (!mounted.current) return;
      setReviewing(progress);
      const finished =
        progress.state === 'done' ||
        progress.state === 'failed' ||
        progress.state === 'cancelled';
      if (finished && lastState === 'running') {
        void refresh();
        void refreshReviewInfo();
        if (progress.state === 'done') {
          pushToast({
            tone: 'success',
            title: `联网复核完成：${progress.succeeded} 首已更新`,
            detail:
              progress.noSignal > 0
                ? `${progress.noSignal} 首未找到有效情报，保持原判`
                : undefined,
          });
        } else if (progress.state === 'failed') {
          pushToast({ tone: 'error', title: '联网复核中断', detail: progress.message });
        }
      }
      lastState = progress.state;
    });
    return unsubscribe;
  }, [state, refresh, pushToast, refreshReviewInfo]);

  const runReview = useCallback(
    async (songIds?: string[], options?: { includeReviewed?: boolean }) => {
      try {
        const result = await api.reviewRun(
          songIds ? { songIds } : options?.includeReviewed ? { includeReviewed: true } : {},
        );
        if (!result.started) {
          pushToast({ tone: 'info', title: result.message ?? '没有需要复核的曲目' });
          return;
        }
        pushToast({
          tone: 'info',
          title: `开始联网复核 ${result.queued} 首`,
          detail: '将采集热评、歌词、标签等外部情报',
        });
      } catch (err) {
        const message = (err as Error).message;
        pushToast({
          tone: 'error',
          title: '无法开始联网复核',
          detail: message.includes('AI') ? '请先在设置页配置 AI 接口' : message,
        });
      }
    },
    [pushToast],
  );

  const cancelReview = useCallback(async () => {
    try {
      await api.reviewCancel();
      pushToast({ tone: 'info', title: '已请求停止联网复核' });
    } catch (err) {
      pushToast({ tone: 'error', title: '停止失败', detail: (err as Error).message });
    }
  }, [pushToast]);

  const lowConfidenceCount = useMemo(
    () => stats?.lowConfidence ?? songs.filter((s) => s.confidence === 'low').length,
    [stats, songs],
  );

  return {
    songs,
    lastPull,
    stats,
    settings,
    platforms,
    state,
    error,
    busy,
    toasts,
    tagging,
    reviewing,
    reviewInfo,
    lowConfidenceCount,
    load,
    refresh,
    assign,
    patchSong,
    removeSongs,
    runImport,
    remap,
    resetMock,
    clearLibrary,
    saveSettings,
    runTagging,
    cancelTagging,
    runReview,
    cancelReview,
    refreshReviewInfo,
    pushToast,
    dismissToast,
  };
}

export type LibraryStore = ReturnType<typeof useLibrary>;
