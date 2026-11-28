/**
 * 领域类型：前后端共享的唯一事实来源。
 *
 * Phase 1 只覆盖「歌单整理」所需字段；Phase 2+ 的 AI 打标字段
 * （language / energy / mood ...）已在类型上留好，向后兼容。
 */

/** 五个听感场景（主歌单）。代码写死的枚举，AI 不参与命名。 */
export type TargetPlaylist = 'focus' | 'midnight' | 'daily' | 'hype' | 'quirky';

export type PlatformId = 'netease' | 'qq' | 'manual';

export type ParseStatus = 'pending' | 'processing' | 'done' | 'error';

export type LanguageTag = 'zh' | 'ja' | 'en' | 'instrumental' | 'other';

export type VocalDensity = 'none' | 'low' | 'medium' | 'high';

export type EnergyLevel = 1 | 2 | 3 | 4 | 5;

export type BpmFeel = 'slow' | 'mid' | 'fast';

export type Confidence = 'high' | 'medium' | 'low';

/**
 * 解析来源：
 * - `manual`  用户手改 / 导入即确定
 * - `mock`    Phase 1 内置 Mock 数据
 * - `ai`      Phase 2 AI 批量解析
 * - `ai_web`  Phase 2.5 联网复核（补充了热评/标签/搜索结果）
 * - `rule`    仅靠确定性规则补齐（如纯文本导入缺字段）
 */
export type AnalysisSource = 'manual' | 'mock' | 'ai' | 'ai_web' | 'rule';

/**
 * 联网复核的证据快照。
 * 存进 SongItem 是为了让用户点开详情能看到「凭什么这么判」，
 * 而不是只看到一个更高置信度的结论。
 */
export interface ReviewEvidence {
  acoustics?: SongItem['acoustics'];
  /** 本次采集完成时间 */
  fetchedAt: string;
  /** 网易云热评文本（已过滤掉无意义打卡与个人故事） */
  hotComments: string[];
  /** 热评原始条数（过滤前），用于说明「过滤了多少噪音」 */
  commentsScanned: number;
  /** 是否有歌词，以及歌词行数 */
  lyric: { available: boolean; lineCount: number };
  /** Last.fm 标签 */
  lastfmTags: string[];
  /** Last.fm 匹配到的曲目/艺人名，便于确认没匹配错 */
  lastfmMatch?: string;
  /** 联网搜索摘要 */
  searchSnippets: Array<{ title: string; snippet: string; url?: string }>;
  /** 本次实际生效的数据源 */
  sourcesUsed: Array<'netease' | 'lastfm' | 'search'>;
  /** 采集过程中的问题（例如某源超时），不影响其它源 */
  warnings: string[];
}

export interface SongItem {
  syncReceipts?: Array<{ platform: 'netease' | 'qq'; accountId: string; playlistId: string; scene: TargetPlaylist; syncedAt: string }>;
  pullBatchId?: string;
  acousticId?: string;
  acoustics?: { source: 'reccobeats'; id: string; fetchedAt: string; bpm?: number; energy?: number; valence?: number; firstReleaseYear?: number };
  recordingGroup?: string;
  separateRecording?: boolean;
  sources?: Array<{ platform: PlatformId; platformTrackId?: string; localId: string }>;
  id: string;
  /** 原平台歌曲 ID，写回平台时必需。无 ID 的曲目同步时会被跳过。 */
  platformTrackId?: string;
  platform: PlatformId;
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;

  /** AI 解析字段 */
  status: ParseStatus;
  language?: LanguageTag;
  vocal_density?: VocalDensity;
  energy?: EnergyLevel;
  bpm_feel?: BpmFeel;
  mood?: string[];
  sub_genre?: string;
  is_experimental?: boolean;
  confidence?: Confidence;
  /** 模型判断与人工确认独立；历史人工结果迁移时保留原 confidence。 */
  humanReviewed?: boolean;
  assignmentLocked?: boolean;
  personalTags?: string[];
  reviewOutcome?: 'updated' | 'no_signal' | 'failed' | 'invalid';
  reviewError?: string;
  analysisTaskId?: string;
  reviewTaskId?: string;
  reason?: string;
  target_playlist?: TargetPlaylist;

  /** 解析来源与时间戳，便于 Phase 2 增量重跑 */
  analysisSource?: AnalysisSource;
  analyzedAt?: string;
  errorMessage?: string;

  /** Phase 2.5：联网复核证据，仅复核过的曲目才有 */
  evidence?: ReviewEvidence;
  /** 是否已做过联网复核（前端用它打「已复核」角标） */
  webReviewed?: boolean;

  /** 导入溯源 */
  originPlaylistId?: string;
  importedAt?: string;
  tagged?: boolean;
}

/** 平台歌单（拉取到的原始歌单） */
export interface PlatformPlaylist {
  canAppend?: boolean;
  id: string;
  name: string;
  platform: Exclude<PlatformId, 'manual'>;
  trackCount: number;
  coverUrl?: string;
  creatorName?: string;
  fetchedAt?: string;
}

/** 后端持久化的整体文档 */
export interface LibraryState {
  lastPull?: { id: string; at: string; addedIds: string[]; fetched: number };
  version: number;
  songs: SongItem[];
  sourcePlaylists: PlatformPlaylist[];
  updatedAt: string;
}

export interface Settings {
  preferences?: { allowLowVocals: boolean; focusMaxEnergy: number; hypeMinEnergy: number; reviewConcurrency: number; inputPrice: number; outputPrice: number; secondsPerSong: number };
  /** OpenAI 兼容接口配置，仅存本地服务端 */
  ai: {
    baseUrl: string;
    apiKey: string;
    model: string;
    /** 每批送标歌曲数，Phase 2 用 */
    batchSize: number;
    temperature: number;
  };
  sync: {
    /** 每批添加歌曲数 */
    chunkSize: number;
    /** 批间隔（毫秒） */
    throttleMs: number;
    /** 单批失败重试次数 */
    maxRetries: number;
  };
  /** Phase 2.5：联网复核的外部情报源，全部可选 */
  review: {
    /** Last.fm API Key；留空则跳过该源 */
    lastfmApiKey: string;
    /** 联网搜索服务商 */
    searchProvider: 'none' | 'tavily' | 'serper';
    /** 对应服务商的 API Key */
    searchApiKey: string;
    /** 单曲情报采集的总超时（毫秒） */
    timeoutMs: number;
  };
}

/** 同步执行计划（Dry Run 预览） */
export interface SyncPlanEntry {
  playlist: TargetPlaylist;
  playlistName: string;
  platformPlaylistId?: string;
  existingTracks?: number;
  action?: 'create' | 'append';
  candidatePlaylists?: Array<{ id: string; name: string; trackCount?: number; canAppend?: boolean }>;
  requiresTargetSelection?: boolean;
  /** 待写入曲目 */
  tracks: Array<{ id: string; title: string; artist: string; platformTrackId: string }>;
}

export interface SyncPlan {
  directTargetPlaylistId?: string;
  /** Keep target controls even when all tracks were deduplicated. */
  targets?: SyncPlanEntry[];
  sortPreset?: 'original' | 'energy' | 'language' | 'arc';
  planId?: string;
  platform?: 'netease' | 'qq';
  accountId?: string;
  libraryRevision?: string;
  expiresAt?: string;
  totalTracks: number;
  willCreate: SyncPlanEntry[];
  /** 无 platformTrackId，无法写回而被跳过的曲目 */
  skipped: Array<{ id: string; title: string; artist: string; reason: string }>;
  /** 本次不会触碰原歌单的声明，前端要展示 */
  guardrails: string[];
}

export interface ImportResult {
  added: SongItem[];
  duplicates: number;
  invalidLines: string[];
}

export type ViewId = 'board' | 'library' | 'playlists' | 'import' | 'platforms' | 'settings' | 'tools';

export interface HealthResponse {
  ok: boolean;
  name: string;
  version: string;
  /** 已交付的最高阶段（1–4）；四个阶段均已完成，故为 4 */
  phase: number;
  storageFile: string;
  uptimeSeconds: number;
}
