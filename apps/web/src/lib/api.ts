import type {
  HealthResponse,
  ImportResult,
  LibraryStats,
  Settings,
  SongItem,
  SyncPlan,
  TargetPlaylist,
  LibraryState,
  PlatformPlaylist,
} from '@musicmanage/shared';

const BASE = '/api';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(0, '无法连接本地服务，请确认 `pnpm dev:server` 已启动');
  }

  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;

  if (!response.ok) {
    throw new ApiError(response.status, payload?.message ?? `请求失败 (${response.status})`);
  }
  return (payload && Object.hasOwn(payload, 'data') ? payload.data : payload) as T;
}

export interface PlaylistCatalog { platform: 'netease' | 'qq'; accountId: string; fetchedAt: string; playlists: PlatformPlaylist[] }

/** 归类可被清空，所以 target_playlist 必须允许显式 null（交回规则判定） */
export type SongPatch = Omit<Partial<SongItem>, 'target_playlist'> & {
  target_playlist?: TargetPlaylist | null;
};

export interface MaskedSettings extends Omit<Settings, 'ai' | 'review'> {
  ai: Settings['ai'] & { apiKeySet: boolean; apiKeyLength: number };
  review: Omit<Settings['review'], 'lastfmApiKey' | 'searchApiKey'> & {
    lastfmApiKeySet: boolean;
    searchApiKeySet: boolean;
  };
}

export interface PlatformSummary {
  platform: 'netease' | 'qq';
  displayName: string;
  implemented: boolean;
  capabilities: {
    qrLogin: boolean;
    pullPlaylists: boolean;
    createPlaylist: boolean;
    addTracks: boolean;
  };
  /** Phase 3/4：运行时可用性（QQ 依赖外部 CLI，未安装时 ready=false） */
  runtime?: { ready: boolean; hint: string | null };
}

export interface PlatformStatus {
  userId?: string;
  platform: 'netease' | 'qq';
  implemented: boolean;
  loggedIn: boolean;
  nickname?: string;
  avatarUrl?: string;
  message: string;
}

/** AI 打标进度（与 server/src/ai/tagging.ts 的 TaggingProgress 对应） */
export interface TaggingProgress {
  state: 'idle' | 'running' | 'done' | 'failed' | 'cancelled';
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  batchIndex: number;
  batchTotal: number;
  currentTitles: string[];
  message: string;
  startedAt: string | null;
  finishedAt: string | null;
  errors: Array<{ batch: number; message: string }>;
}

/** Phase 2.5 联网复核进度（与 server/src/ai/webReview.ts 对应） */
export interface ReviewProgress {
  state: 'idle' | 'running' | 'done' | 'failed' | 'cancelled';
  total: number;
  processed: number;
  succeeded: number;
  noSignal: number;
  failed: number;
  currentTitle: string | null;
  message: string;
  startedAt: string | null;
  finishedAt: string | null;
  errors: Array<{ title: string; message: string }>;
  lastEvidence: { title: string; sources: string[]; warnings?: string[] } | null;
}

/** 待复核概览：数量 + 各情报源是否可用 */
export interface ReviewCandidates {
  count: number;
  /** 已复核过、但依然是 low 的曲目数（可主动重查） */
  stillLowAfterReview: number;
  aiReady: boolean;
  lastfmConfigured: boolean;
  searchConfigured: boolean;
  searchProvider: 'none' | 'tavily' | 'serper';
}

/** 同步进度（与 server/src/sync/syncRunner.ts 的 SyncProgress 对应） */export interface SyncPlaylistProgress {
  scene: TargetPlaylist;
  playlistName: string;
  platformPlaylistId: string | null;
  created: boolean;
  totalTracks: number;
  addedTracks: number;
  failedTracks: number;
  state: 'pending' | 'creating' | 'writing' | 'done' | 'failed';
  message: string;
}

export interface SyncProgress {
  state: 'idle' | 'running' | 'done' | 'failed' | 'cancelled';
  platform: string | null;
  playlistTotal: number;
  playlistDone: number;
  trackTotal: number;
  trackAdded: number;
  trackFailed: number;
  currentBatch: number;
  batchTotal: number;
  playlists: SyncPlaylistProgress[];
  message: string;
  startedAt: string | null;
  finishedAt: string | null;
  errors: Array<{ scene: TargetPlaylist; message: string }>;
}

export interface LoginQrResult {
  mode: 'qr' | 'direct';
  qrBase64?: string;
  key?: string;
  expiresInSeconds?: number;
  login?: { loggedIn: boolean; nickname?: string };
}

export interface PersistentJob {
  id: string; kind: 'ai' | 'review' | 'sync' | 'evaluation'; state: string; createdAt: string; message?: string; platform?: 'netease' | 'qq';
  items: Array<{ id: string; title: string; state: string; message?: string }>;
}
export interface EvaluationData {
  dataset: Array<{ song: SongItem; expected: TargetPlaylist[] }>;
  runs: Array<{ id: string; createdAt: string; model: string; promptVersion: string; state: string; mode: string;
    datasetVersion?: string; baselineRunId?: string;
    tokens: number | null; latencyMs: number; requests: number; costUsd: number | null;
    items: Array<{ song: SongItem; predicted?: TargetPlaylist; expected: TargetPlaylist[]; error?: string }>;
    metrics: { labeled: number; correct: number; accuracy: number | null; needsCorrection: number; fixed: number; regressed: number; confusion: Record<string, number> } }>;
}

export const api = {
  preview: (id: string) => request<{ url: string | null; source?: string; seconds: number; message?: string }>(`/songs/${id}/preview`),
  fetchAcoustics: (id: string) => request<SongItem['acoustics']>(`/songs/${id}/acoustics`, { method: 'POST' }),
  calibration: (id: string, remove = false) => request('/calibration', { method: 'POST', body: JSON.stringify({ id, remove }) }),
  linkRecordings: (ids: string[], unlink = false) => request('/recordings/link', { method: 'POST', body: JSON.stringify({ ids, unlink, confirmed: true }) }),
  maintenanceContext: () => request<{ lastPull?: LibraryState['lastPull']; calibration: Array<{ id: string; song: SongItem }>; candidates: Array<Array<Pick<SongItem, 'id' | 'title' | 'artist' | 'album' | 'durationMs' | 'platform' | 'recordingGroup'>>> }>('/maintenance/context'),
  estimate: (kind: 'ai' | 'review', batchId?: string) => request<{ songs: number; calls: number; concurrency: number; seconds: number; costUsd: number | null; note: string }>(`/jobs/estimate?kind=${kind}${batchId ? `&batchId=${encodeURIComponent(batchId)}` : ''}`),
  snapshots: () => request<string[]>('/maintenance/snapshots'),
  snapshot: () => request<{ name: string | null }>('/maintenance/snapshot', { method: 'POST' }),
  restore: (name: string) => request<{ songs: SongItem[] }>('/maintenance/restore', { method: 'POST', body: JSON.stringify({ name }) }),
  undo: () => request<{ songs: SongItem[] }>('/songs/undo', { method: 'POST' }),
  jobs: () => request<PersistentJob[]>('/jobs'),
  resumeJob: (id: string) => request(`/jobs/${id}/resume`, { method: 'POST' }),
  cancelJob: (id: string) => request(`/jobs/${id}/cancel`, { method: 'POST' }),
  evaluation: () => request<EvaluationData>('/evaluation'),
  sampleEvaluation: () => request<EvaluationData>('/evaluation/sample', { method: 'POST', body: JSON.stringify({ count: 75 }) }),
  evaluationLabels: (items: Array<{ id: string; expected: TargetPlaylist[] }>) => request<EvaluationData>('/evaluation/labels', { method: 'PUT', body: JSON.stringify({ items }) }),
  runEvaluation: (mode: 'snapshot' | 'model', prices: { inputPrice?: number; outputPrice?: number }) => request('/evaluation/run', { method: 'POST', body: JSON.stringify({ mode, ...prices }) }),
  health: () => request<HealthResponse>('/health'),

  songs: () =>
    request<{ songs: SongItem[]; total: number; stats: LibraryStats; lastPull?: LibraryState['lastPull'] }>('/songs'),

  createSong: (body: { title: string; artist: string; album?: string }) =>
    request<SongItem>('/songs', { method: 'POST', body: JSON.stringify(body) }),

  updateSong: (id: string, patch: SongPatch) =>
    request<SongItem>(`/songs/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),

  bulkUpdate: (ids: string[], patch: SongPatch) =>
    request<{ updated: number; stats: LibraryStats }>('/songs/bulk', {
      method: 'POST',
      body: JSON.stringify({ ids, patch }),
    }),

  deleteSongs: (ids: string[]) =>
    request<{ deleted: number; stats: LibraryStats }>('/songs/delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  remap: () =>
    request<{ remapped: number; skipped: number; songs: SongItem[]; stats: LibraryStats }>(
      '/songs/remap',
      { method: 'POST' },
    ),

  import: (body: {
    content: string;
    format?: 'auto' | 'text' | 'csv' | 'json';
    platform?: SongItem['platform'];
  }) =>
    request<ImportResult & { songs: SongItem[]; stats: LibraryStats }>('/import', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  exportUrl: (format: 'txt' | 'csv' | 'json', scene?: TargetPlaylist) =>
    `${BASE}/export/${format}${scene ? `?scene=${scene}` : ''}`,

  stats: () => request<LibraryStats>('/stats'),

  playlistCatalog: (platform: 'netease' | 'qq') => request<PlaylistCatalog | null>(`/platforms/${platform}/playlist-library`),
  restorePlaylists: (platform: 'netease' | 'qq') => request<PlaylistCatalog>(`/platforms/${platform}/playlist-library/restore`, { method: 'POST' }),
  playlistSongs: (platform: 'netease' | 'qq', id: string) => request<{ playlist: PlatformPlaylist; songs: SongItem[]; fetchedAt: string }>(`/platforms/${platform}/playlist-library/${encodeURIComponent(id)}`),
  refreshPlaylist: (platform: 'netease' | 'qq', id: string) => request<{ playlist: PlatformPlaylist; songs: SongItem[]; fetchedAt: string }>(`/platforms/${platform}/playlist-library/${encodeURIComponent(id)}/refresh`, { method: 'POST' }),
  syncPlan: (body: { platform: 'netease' | 'qq'; scenes?: TargetPlaylist[]; choices?: Record<string, string>; resumeJobId?: string; songIds?: string[]; sortPreset?: 'original' | 'energy' | 'language' | 'arc'; targetPlaylistId?: string }) =>
    request<SyncPlan>('/sync/plan', { method: 'POST', body: JSON.stringify(body) }),

  platforms: () => request<PlatformSummary[]>('/platforms'),

  platformStatus: (platform: 'netease' | 'qq') =>
    request<PlatformStatus>(`/platforms/${platform}/status`),

  settings: () => request<MaskedSettings>('/settings'),

  saveSettings: (body: unknown) =>
    request<MaskedSettings>('/settings', { method: 'PUT', body: JSON.stringify(body) }),

  clearApiKey: () => request<MaskedSettings>('/settings/apikey', { method: 'DELETE' }),

  testAi: () =>
    request<{ ok: boolean; latencyMs: number; model?: string; message: string }>(
      '/settings/test-ai',
      { method: 'POST' },
    ),

  resetMock: () =>
    request<{ songs: SongItem[]; stats: LibraryStats }>('/maintenance/reset-mock', {
      method: 'POST',
    }),

  clearLibrary: () =>
    request<{ songs: SongItem[]; stats: LibraryStats }>('/maintenance/clear', {
      method: 'POST',
    }),

  // ---------------- Phase 2：AI 打标 ----------------
  aiRun: (body: { songIds?: string[]; overwriteManual?: boolean; onlyPending?: boolean } = {}) =>
    request<{ started: boolean; queued?: number; skipped?: number; message?: string }>('/ai/run', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  aiProgress: () => request<TaggingProgress>('/ai/progress'),

  aiCancel: () => request<TaggingProgress>('/ai/cancel', { method: 'POST' }),

  // ---------------- Phase 2.5：低置信度联网复核 ----------------
  reviewCandidates: () => request<ReviewCandidates>('/review/candidates'),

  reviewRun: (body: { songIds?: string[]; includeReviewed?: boolean } = {}) =>
    request<{ started: boolean; queued?: number; message?: string }>('/review/run', {
      method: 'POST',
      body: JSON.stringify(body),
    }),


  reviewProgress: () => request<ReviewProgress>('/review/progress'),

  reviewCancel: () => request<ReviewProgress>('/review/cancel', { method: 'POST' }),

  // ---------------- Phase 3 / 4：平台 ----------------
  platformLogin: (platform: 'netease' | 'qq') =>
    request<LoginQrResult>(`/platforms/${platform}/login`, { method: 'POST' }),

  platformPoll: (platform: 'netease' | 'qq') =>
    request<{
      status: 'waiting' | 'scanned' | 'confirmed' | 'expired';
      login?: { loggedIn: boolean; nickname?: string };
    }>(`/platforms/${platform}/login/poll`),

  platformPull: (platform: 'netease' | 'qq', playlistIds?: string[]) =>
    request<{ pulled: number; total: number; playlists: number; stats: LibraryStats }>(
      `/platforms/${platform}/pull`,
      { method: 'POST', body: JSON.stringify({ playlistIds }) },
    ),

  // ---------------- 同步执行 ----------------
  syncRun: (body: { platform: 'netease' | 'qq'; planId: string; confirmed: boolean }) =>
    request<{ started: boolean; playlists: number; tracks: number }>('/sync/run', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  syncProgress: () => request<SyncProgress>('/sync/progress'),

  syncCancel: () => request<SyncProgress>('/sync/cancel', { method: 'POST' }),
};

/**
 * 订阅 SSE 进度流。返回取消订阅函数。
 * EventSource 自带断线重连（服务端下发 retry: 2000）。
 */
export function subscribeSse<T>(
  path: '/ai/stream' | '/sync/stream' | '/review/stream',
  onMessage: (payload: T) => void,
  onError?: () => void,
): () => void {
  const source = new EventSource(`${BASE}${path}`);
  source.onmessage = (event) => {
    try {
      onMessage(JSON.parse(event.data) as T);
    } catch {
      // 忽略无法解析的心跳/半包
    }
  };
  source.onerror = () => {
    onError?.();
  };
  return () => source.close();
}
