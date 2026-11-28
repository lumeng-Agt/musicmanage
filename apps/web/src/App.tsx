import { MaintenanceBar } from '@/components/views/MaintenanceBar';
import { PreferencesPanel } from '@/components/views/PreferencesPanel';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, ServerOff } from 'lucide-react';
import {
  EMPTY_FILTERS,
  filterSongs,
  groupRecordings,
  computeStats,
  isSyncedToScene,
  type LibraryFilters,
  type SongItem,
  type TargetPlaylist,
  type ViewId,
  type PlatformPlaylist,
} from '@musicmanage/shared';
import { useLibrary } from '@/hooks/useLibrary';
import { api } from '@/lib/api';
import { Sidebar } from '@/components/layout/Sidebar';
import { Topbar } from '@/components/layout/Topbar';
import { Toaster } from '@/components/ui/Toaster';
import { Button } from '@/components/ui/Button';
import { BoardView } from '@/components/views/BoardView';
import { LibraryView } from '@/components/views/LibraryView';
import { ImportView } from '@/components/views/ImportView';
import { PlatformsView } from '@/components/views/PlatformsView';
import { SettingsView } from '@/components/views/SettingsView';
import { SyncDialog } from '@/components/views/SyncDialog';
import { Inspector } from '@/components/library/Inspector';
import { ToolsView } from '@/components/views/ToolsView';
import { AccountPlaylistsView } from '@/components/views/AccountPlaylistsView';
import type { PersistentJob } from '@/lib/api';

const VIEW_META: Record<ViewId, { title: string; subtitle: string }> = {
  board: { title: '场景分析', subtitle: '以能量、人声与情绪辅助判断歌曲，不改变账号原有歌单结构' },
  library: { title: '曲库', subtitle: '全量浏览、批量改判与导出' },
  playlists: { title: '我的歌单', subtitle: '还原账号原有歌单名称、成员与顺序，向已有歌单追加歌曲' },
  import: { title: '导入 / 导出', subtitle: '文本、CSV、JSON 兜底通道' },
  platforms: { title: '平台账号', subtitle: '网易云扫码登录与 QQ 音乐 CLI 桥接' },
  settings: { title: '设置', subtitle: 'AI 接口、打标参数与同步护栏' },
  tools: { title: '任务 / 备份 / 评测', subtitle: '恢复未完成任务，保护曲库，验证分类质量' },
};

export function App() {
  const library = useLibrary();
  const {
    songs,
    stats,
    settings,
    platforms,
    state,
    error,
    busy,
    toasts,
    assign,
    patchSong,
    runImport,
    refresh,
    resetMock,
    clearLibrary,
    saveSettings,
    runTagging,
    tagging,
    reviewing,
    reviewInfo,
    runReview,
    cancelReview,
    pushToast,
    dismissToast,
  } = library;

  const [view, setView] = useState<ViewId>('playlists');
  const [filters, setFilters] = useState<LibraryFilters>(EMPTY_FILTERS);
  const [sceneFilter, setSceneFilter] = useState<TargetPlaylist | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [syncSongIds, setSyncSongIds] = useState<string[]>();
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncRetry, setSyncRetry] = useState<PersistentJob | null>(null);
  const [directTarget, setDirectTarget] = useState<PlatformPlaylist>();
  const [playlistRefreshVersion, setPlaylistRefreshVersion] = useState(0);
  const [reviewQueue, setReviewQueue] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [boardSyncScope, setBoardSyncScope] = useState<'pending' | 'all'>('pending');
  const [librarySyncScope, setLibrarySyncScope] = useState<'pending' | 'synced' | 'all'>('all');
  const [platformAccounts, setPlatformAccounts] = useState<Record<string, string | undefined>>({});
  const syncScope = view === 'board' ? boardSyncScope : librarySyncScope;
  const synced = useCallback((song: SongItem) => isSyncedToScene(song, platformAccounts[song.platform]), [platformAccounts]);
  const syncedCount = useMemo(() => songs.filter(synced).length, [songs, synced]);
  const scopeSongs = useMemo(() => songs.filter((s) => syncScope === 'all' || (syncScope === 'synced' ? synced(s) : !synced(s))), [songs, syncScope, synced]);
  const scopeStats = useMemo(() => computeStats(scopeSongs), [scopeSongs]);
  useEffect(() => {
    const visible = new Set(scopeSongs.map((song) => song.id));
    setSelectedIds((previous) => {
      const next = new Set([...previous].filter((id) => visible.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [scopeSongs]);

  const filtered = useMemo(
    () =>
      filterSongs(groupRecordings(filters.pullBatchId ? scopeSongs.filter((s) => s.pullBatchId === filters.pullBatchId) : scopeSongs), {
        filters: { ...filters, scenes: sceneFilter ? [sceneFilter] : filters.scenes },
      }),
    [scopeSongs, filters, sceneFilter],
  );

  const activeSong = useMemo(
    () => songs.find((song) => song.id === activeId) ?? null,
    [songs, activeId],
  );

  /** 各平台的实际登录态：由平台页探测，SyncDialog 据此决定是否可执行 */
  const [platformLoggedIn, setPlatformLoggedIn] = useState<Record<string, boolean>>({});

  // 定期探测登录态（后端 8787 仍在本地，开销很小）
  useEffect(() => {
    if (state !== 'ready') return;
    let cancelled = false;
    const probe = async () => {
      const entries = await Promise.all(
        (['netease', 'qq'] as const).map(async (platform) => {
          try {
            const status = await api.platformStatus(platform);
            return [platform, status.loggedIn, status.userId] as const;
          } catch {
            return [platform, false, undefined] as const;
          }
        }),
      );
      if (!cancelled) {
        setPlatformLoggedIn(Object.fromEntries(entries.map(([p, loggedIn]) => [p, loggedIn])));
        setPlatformAccounts(Object.fromEntries(entries.map(([p, , id]) => [p, id])));
      }
    };
    void probe();
    const timer = window.setInterval(probe, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [state]);

  const handleSelect = useCallback((id: string, event: React.MouseEvent) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (event.metaKey || event.ctrlKey) {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      } else if (event.shiftKey && prev.size > 0) {
        next.add(id);
      } else {
        next.clear();
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleFiltersChange = useCallback((patch: Partial<LibraryFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  const resetFilters = useCallback(() => {
    setFilters(EMPTY_FILTERS);
    setSceneFilter(null);
  }, []);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }, [refresh]);

  const openSong = useCallback((song: SongItem) => { setReviewQueue(filtered.map((s) => s.id)); setActiveId(song.id); }, [filtered]);
  const nextSong = (step: number) => {
    const queue = reviewQueue.length ? reviewQueue : filtered.map((s) => s.id);
    const index = queue.indexOf(activeId ?? '');
    const next = queue.slice(0).filter((id) => songs.some((s) => s.id === id));
    const position = next.indexOf(activeId ?? '');
    const id = next[(position >= 0 ? position : index) + step];
    setActiveId(id ?? null);
    if (!id) pushToast({ tone: 'info', title: '已到达复核队列末尾' });
  };
  const undoReview = async () => {
    try { await api.undo(); await refresh(); pushToast({ tone: 'success', title: '已撤销最近一次人工操作' }); }
    catch (err) { pushToast({ tone: 'error', title: '撤销失败', detail: (err as Error).message }); }
  };
  const openReviewQueue = () => {
    const queue = songs.filter((s) => !s.humanReviewed && (s.confidence === 'low' || s.status === 'error'));
    setReviewQueue(queue.map((s) => s.id)); setActiveId(queue[0]?.id ?? null);
    setView('library'); setSceneFilter(null); setFilters({ ...EMPTY_FILTERS, onlyNeedsReview: true });
  };

  const bulkAssign = useCallback(
    async (target: TargetPlaylist) => {
      const ids = [...selectedIds];
      if (ids.length === 0) return;
      await assign(ids, target);
      setSelectedIds(new Set());
      pushToast({ tone: 'success', title: `已将 ${ids.length} 首归入「${target}」` });
    },
    [selectedIds, assign, pushToast],
  );

  const bulkDelete = useCallback(async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    await library.removeSongs(ids);
    setSelectedIds(new Set());
    if (activeId && ids.includes(activeId)) setActiveId(null);
  }, [selectedIds, library, activeId]);

  // 键盘：Esc 清空选择 / 关闭详情
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !syncOpen) {
        if (selectedIds.size > 0) setSelectedIds(new Set());
        else if (activeId) setActiveId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedIds, activeId, syncOpen]);

  // 详情面板只在看板/曲库视图显示
  const showInspector = view === 'board' || view === 'library' || view === 'playlists';

  if (state === 'offline') {
    return (
      <div className="app-canvas flex h-screen items-center justify-center p-6">
        <div className="max-w-[720px] rounded-[14px] border border-line bg-surface p-6 text-center">
          <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-[11px] border border-danger/25 bg-danger/[0.07]">
            <ServerOff size={19} strokeWidth={1.8} className="text-danger" />
          </div>
          <h1 className="text-[15px] font-semibold text-ink">{error?.includes('损坏') || error?.includes('结构无效') ? '曲库需要恢复' : '本地服务未连接'}</h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-3">
            {error ?? '无法访问 API。'}
          </p>
          {!error?.includes('损坏') && !error?.includes('结构无效') && <code className="mt-3 block rounded-[6px] bg-inset px-3 py-2 text-left font-mono text-[11.5px] text-ink-2">
            pnpm dev:server
          </code>}
          <ToolsView recoveryOnly onChanged={() => void library.load()} />
          <Button
            variant="primary"
            size="md"
            className="mt-3"
            onClick={() => void library.load()}
            icon={<RefreshCw size={13} strokeWidth={2} />}
            block
          >
            重试连接
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="app-canvas flex h-screen w-screen overflow-hidden">
      <Sidebar
        view={view}
        onNavigate={setView}
        stats={stats}
        online={state === 'ready'}
        lowConfidence={stats?.needsReview ?? 0}
        aiConfigured={settings?.ai.apiKeySet ?? false}
        onReviewLow={openReviewQueue}
      />

      <main className="flex min-w-0 flex-1 flex-col">
        <Topbar
          showSceneActions={view !== 'playlists'}
          title={VIEW_META[view].title}
          subtitle={VIEW_META[view].subtitle}
          onSync={() => { setSyncSongIds(undefined); setSyncRetry(null); setSyncOpen(true); }}
          onRefresh={() => void handleRefresh()}
          onAnalyze={() => void runTagging()}
          tagging={tagging}
          refreshing={refreshing}
          right={
            selectedIds.size > 0 ? (
              <span className="hidden items-center gap-1.5 rounded-full border border-midnight/30 bg-midnight/[0.08] px-2.5 py-1 text-[11px] text-ink-2 sm:inline-flex">
                已选 <span className="font-mono text-ink tnum">{selectedIds.size}</span>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="ml-0.5 text-ink-4 hover:text-ink"
                  aria-label="取消选择"
                >
                  ×
                </button>
              </span>
            ) : null
          }
        />

        {(view === 'board' || view === 'library') && <div aria-label="同步状态视图" className="flex flex-wrap items-center gap-2 border-b border-line px-6 py-2 text-xs text-ink-3">
          {(['pending', 'synced', 'all'] as const).map((scope) => <Button key={scope} size="sm" variant={syncScope === scope ? 'surface' : 'ghost'} onClick={() => {
            if (scope === 'synced') { setView('library'); setLibrarySyncScope('synced'); }
            else if (view === 'board') setBoardSyncScope(scope);
            else setLibrarySyncScope(scope);
            setSelectedIds(new Set()); setActiveId(null); resetFilters();
          }}>{scope === 'pending' ? `待同步 ${songs.length - syncedCount} 首` : scope === 'synced' ? `已同步 ${syncedCount} 首` : `显示全部 ${songs.length} 首`}</Button>)}
          <span>{syncScope === 'pending' ? '已同步到当前场景的歌曲已收起，可在「已同步」中查看。' : syncScope === 'synced' ? '根据已保存的同步成功记录展示；平台外部改动不会自动反映。' : '完整曲库，包含待同步与已同步歌曲。'}</span>
        </div>}
        {(view === 'board' || view === 'library') && <MaintenanceBar songs={songs} lastPull={library.lastPull} filters={{ ...filters, scenes: sceneFilter ? [sceneFilter] : filters.scenes }} onFilters={(next) => { setSceneFilter(null); setFilters(next); }} onAnalyze={(ids) => void runTagging({ songIds: ids })} onReview={(ids) => void runReview(ids)} onSync={(ids) => { setSyncRetry(null); setSyncSongIds(ids); setSyncOpen(true); }} />}
        {/* 数据加载中的轻提示，不遮挡内容 */}
        {state === 'loading' ? (
          <div className="flex items-center gap-2 border-b border-line bg-midnight/[0.05] px-6 py-1.5">
            <RefreshCw size={11} className="animate-spin text-midnight" />
            <span className="text-[11px] text-ink-3">正在加载本地曲库…</span>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            {view === 'board' ? (
              <BoardView
                songs={scopeSongs}
                filtered={filtered}
                stats={scopeStats}
                filters={filters}
                sceneFilter={sceneFilter}
                selectedIds={selectedIds}
                onFiltersChange={handleFiltersChange}
                onSceneFilterChange={setSceneFilter}
                onSelect={handleSelect}
                onSelectAll={() => setSelectedIds(new Set(filtered.map((song) => song.id)))}
                onClearSelection={() => setSelectedIds(new Set())}
                onOpen={openSong}
                onAssign={assign}
                onDragStartTracks={(ids) => (selectedIds.has(ids[0]) ? [...selectedIds] : ids)}
                onReviewLow={openReviewQueue}
                onWebReview={() => void runReview()}
                onRecheckWebReview={() => void runReview(undefined, { includeReviewed: true })}
                onCancelWebReview={() => void cancelReview()}
                reviewInfo={reviewInfo}
                reviewing={reviewing}
                onResetFilters={resetFilters}
                onGoImport={() => setView('import')}
              />
            ) : null}

            {view === 'library' ? (
              <LibraryView
                songs={scopeSongs}
                filtered={filtered}
                filters={filters}
                sceneFilter={sceneFilter}
                selectedIds={selectedIds}
                onFiltersChange={handleFiltersChange}
                onSceneFilterChange={setSceneFilter}
                onSelect={handleSelect}
                onSelectAll={() => setSelectedIds(new Set(filtered.map((song) => song.id)))}
                onOpen={openSong}
                onAssign={assign}
                onDragStartTracks={(ids) => (selectedIds.has(ids[0]) ? [...selectedIds] : ids)}
                onBulkAssign={bulkAssign}
                onBulkDelete={bulkDelete}
                onClearSelection={() => setSelectedIds(new Set())}
                onResetFilters={resetFilters}
              />
            ) : null}

            {view === 'import' ? <ImportView onImport={runImport} busy={busy === 'import'} /> : null}
            {view === 'playlists' ? <AccountPlaylistsView refreshVersion={playlistRefreshVersion} songs={songs} onChanged={() => void refresh()} onOpen={openSong} onAssign={assign} onAdd={(target, ids) => { setDirectTarget(target); setSyncRetry(null); setSyncSongIds(ids); setSyncOpen(true); }} /> : null}
            {view === 'tools' ? <ToolsView onChanged={() => void refresh()} onResumeSync={(job) => { setSyncRetry(job); setSyncOpen(true); }} /> : null}
            {view === 'platforms' ? (
              <PlatformsView onLibraryChanged={() => void refresh()} />
            ) : null}
            {view === 'settings' ? (
              <div className="flex-1 overflow-y-auto"><PreferencesPanel settings={settings} onSave={saveSettings} onChanged={() => void refresh()} /><SettingsView
                settings={settings}
                onSave={saveSettings}
                onResetMock={resetMock}
                onClearLibrary={clearLibrary}
                busy={busy}
                pushToast={pushToast}
              /></div>
            ) : null}
          </div>

          {showInspector && activeSong ? (
            <Inspector
              song={activeSong}
              preferences={settings?.preferences}
              onClose={() => setActiveId(null)}
              onPatch={patchSong}
              onAssign={assign}
              onReview={(id) => void runReview([id])}
              reviewing={reviewing?.state === 'running'}
              onNext={() => nextSong(1)}
              onPrevious={() => nextSong(-1)}
              onUndo={undoReview}
            />
          ) : null}
        </div>
      </main>

      <SyncDialog
        open={syncOpen}
        onClose={() => { setSyncOpen(false); setDirectTarget(undefined); }}
        platforms={(platforms ?? []).map((p) => ({
          platform: p.platform,
          displayName: p.displayName,
          ready: p.implemented && (p.runtime?.ready ?? true),
          // 登录态由平台页实际探测；SyncDialog 内部会再校验一次
          loggedIn: platformLoggedIn[p.platform] ?? false,
        }))}
        onFinished={() => { void refresh(); if (directTarget) setPlaylistRefreshVersion((v) => v + 1); }}
        resumeJobId={syncRetry?.id}
        initialPlatform={directTarget?.platform ?? syncRetry?.platform}
        targetPlaylistId={directTarget?.id}
        songs={songs}
        songIds={syncSongIds}
      />
      <Toaster toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
