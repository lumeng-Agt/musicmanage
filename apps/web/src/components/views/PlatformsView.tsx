import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CircleDashed,
  Clock3,
  Download,
  KeyRound,
  Loader2,
  LogIn,
  QrCode,
  ShieldX,
  Terminal,
  UserCheck,
} from 'lucide-react';
import { api, type PlatformStatus, type PlatformSummary } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { SectionLabel } from '@/components/ui/Badge';
import { QrLoginDialog } from './QrLoginDialog';

const PLATFORM_META = {
  netease: {
    name: '网易云音乐',
    short: 'NE',
    accent: '#f0565f',
    library: '@neteasecloudmusicapienhanced/api',
    login: '扫码登录',
    note: '在后端集成成熟开源 API 包，扫码、签名与请求全部由该库完成，Cookie 只留在本地服务端。',
  },
  qq: {
    name: 'QQ 音乐',
    short: 'QQ',
    accent: '#34d399',
    library: 'qq-music-cli',
    login: 'CLI 授权',
    note: '通过 Node.js 子进程桥接本地开源 CLI，签名与风控退避留在 CLI 内部，本项目只解析其 JSON 输出。',
  },
} as const;

const CAPABILITIES = [
  { key: 'qrLogin', label: '扫码登录' },
  { key: 'pullPlaylists', label: '拉取歌单' },
  { key: 'createPlaylist', label: '新建歌单' },
  { key: 'addTracks', label: '写入曲目' },
] as const;

/**
 * 平台账号页：真实登录状态 + 拉取歌单。
 * 能力矩阵与可点状态全部来自后端，前端不假设「应该能用」。
 */
export function PlatformsView({ onLibraryChanged }: { onLibraryChanged: () => void }) {
  const [platforms, setPlatforms] = useState<PlatformSummary[]>([]);
  const [statuses, setStatuses] = useState<Record<string, PlatformStatus>>({});
  const [loginTarget, setLoginTarget] = useState<'netease' | 'qq' | null>(null);
  const [pulling, setPulling] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const list = await api.platforms();
    setPlatforms(list);
    const entries = await Promise.all(
      list.map(async (p) => {
        try {
          return [p.platform, await api.platformStatus(p.platform)] as const;
        } catch {
          return null;
        }
      }),
    );
    setStatuses(Object.fromEntries(entries.filter(Boolean) as Array<[string, PlatformStatus]>));
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const handlePull = useCallback(
    async (platform: 'netease' | 'qq') => {
      setPulling(platform);
      setNotice(null);
      try {
        const result = await api.platformPull(platform);
        setNotice(`已从 ${PLATFORM_META[platform].name} 拉取 ${result.pulled} 首（${result.playlists} 张歌单），合并后曲库共 ${result.total} 首；已有标签和人工结果保留`);
        onLibraryChanged();
      } catch (error) {
        setNotice((error as Error).message);
      } finally {
        setPulling(null);
      }
    },
    [onLibraryChanged],
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
      {/* 红线声明 */}
      <div className="mb-5 flex items-start gap-3 rounded-[10px] border border-caution/20 bg-caution/[0.05] px-3.5 py-3">
        <ShieldX size={15} strokeWidth={1.9} className="mt-px shrink-0 text-caution" />
        <div className="min-w-0">
          <p className="text-[12.5px] font-medium text-ink">接入红线</p>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-3">
            本工具<strong className="font-medium text-ink-2">不手写任何 weapi / eapi 加密逻辑</strong>
            ，也不直接请求平台原始接口。所有登录与请求都委派给成熟的开源库或 CLI。
            同时接口层不提供任何删除、清空、覆盖能力 —— 只新建、只追加。
          </p>
        </div>
      </div>

      {notice ? (
        <div className="mb-4 rounded-[8px] border border-midnight/25 bg-midnight/[0.06] px-3 py-2 text-[11.5px] text-ink-2">
          {notice}
        </div>
      ) : null}

      <div className="grid gap-3 xl:grid-cols-2">
        {(['netease', 'qq'] as const).map((id) => {
          const meta = PLATFORM_META[id];
          const summary = platforms.find((p) => p.platform === id);
          const status = statuses[id];
          const implemented = summary?.implemented ?? false;
          const cliReady = summary?.runtime?.ready ?? true;
          const loggedIn = status?.loggedIn ?? false;
          const usable = implemented && cliReady;
          const busy = pulling === id;

          return (
            <div
              key={id}
              className="flex flex-col rounded-[12px] border border-line bg-surface/60 p-4"
            >
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-2.5">
                  <span
                    className="flex size-9 items-center justify-center rounded-[9px] border font-mono text-[11px] font-semibold"
                    style={{
                      borderColor: `${meta.accent}33`,
                      background: `${meta.accent}12`,
                      color: meta.accent,
                    }}
                  >
                    {meta.short}
                  </span>
                  <div>
                    <div className="text-[13.5px] font-semibold text-ink">{meta.name}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-ink-4">{meta.library}</div>
                  </div>
                </div>

                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                    loggedIn
                      ? 'border-positive/30 bg-positive/10 text-positive'
                      : implemented && cliReady
                        ? 'border-line bg-white/[0.03] text-ink-3'
                        : 'border-caution/25 bg-caution/[0.06] text-caution/90',
                  )}
                >
                  {loggedIn ? (
                    <UserCheck size={10} strokeWidth={2.4} />
                  ) : implemented && cliReady ? (
                    <CircleDashed size={10} strokeWidth={2.2} />
                  ) : (
                    <Terminal size={10} strokeWidth={2.2} />
                  )}
                  {loggedIn ? '已登录' : implemented && cliReady ? '未登录' : 'CLI 未安装'}
                </span>
              </div>

              <p className="mt-3 text-[11.5px] leading-relaxed text-ink-3">{meta.note}</p>

              {/* 已登录时展示账号 */}
              {loggedIn ? (
                <div className="mt-2.5 flex items-center gap-2 rounded-[7px] border border-positive/20 bg-positive/[0.05] px-2.5 py-1.5">
                  <UserCheck size={12} className="shrink-0 text-positive" />
                  <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-2">
                    {status?.nickname || '账号已连接'}
                  </span>
                </div>
              ) : null}

              {/* CLI 未安装的明确提示 */}
              {summary?.runtime && !summary.runtime.ready ? (
                <div className="mt-2.5 rounded-[7px] border border-caution/25 bg-caution/[0.05] px-2.5 py-1.5">
                  <p className="text-[10.5px] leading-relaxed text-caution/90">
                    {summary.runtime.hint}
                  </p>
                </div>
              ) : null}

              {/* 能力矩阵：状态由后端 capabilities 决定，前端不猜 */}
              <div className="mt-3 grid grid-cols-2 gap-1.5">
                {CAPABILITIES.map((cap) => {
                  const enabled = summary?.capabilities[cap.key] ?? false;
                  return (
                    <div
                      key={cap.key}
                      className={cn(
                        'flex items-center gap-1.5 rounded-[6px] border px-2 py-1.5 text-[11px]',
                        enabled
                          ? 'border-positive/20 bg-positive/[0.05] text-ink-2'
                          : 'border-line bg-transparent text-ink-4',
                      )}
                    >
                      <span
                        className={cn(
                          'size-[5px] rounded-full',
                          enabled ? 'bg-positive' : 'bg-ink-4/50',
                        )}
                      />
                      {cap.label}
                    </div>
                  );
                })}
              </div>

              <div className="mt-3 flex items-center gap-2 border-t border-line pt-3">
                <Button
                  size="sm"
                  variant={loggedIn ? 'ghost' : 'surface'}
                  disabled={!usable}
                  onClick={() => setLoginTarget(id)}
                  icon={
                    loggedIn ? (
                      <UserCheck size={13} strokeWidth={1.9} />
                    ) : id === 'netease' ? (
                      <QrCode size={13} strokeWidth={1.9} />
                    ) : (
                      <LogIn size={13} strokeWidth={1.9} />
                    )
                  }
                  title={usable ? `登录 ${meta.name}` : summary?.runtime?.hint ?? '适配器不可用'}
                >
                  {loggedIn ? '重新登录' : usable ? meta.login : 'CLI 未安装'}
                </Button>

                <Button
                  size="sm"
                  variant="surface"
                  disabled={!loggedIn || busy}
                  onClick={() => void handlePull(id)}
                  icon={
                    busy ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Download size={13} strokeWidth={1.9} />
                    )
                  }
                  title={loggedIn ? '拉取账号下的歌单与曲目' : '登录后可拉取'}
                >
                  {busy ? '拉取中…' : '拉取歌单'}
                </Button>
              </div>

              {status?.message ? (
                <p className="mt-2 text-[10.5px] text-ink-4">{status.message}</p>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* 路线图 */}
      <div className="mt-6">
        <SectionLabel>接入路线图</SectionLabel>
        <div className="mt-2 overflow-hidden rounded-[10px] border border-line">
          {[
            {
              phase: 'Phase 1',
              title: '骨架与看板',
              state: 'done',
              detail: 'Monorepo + 本地后端 + 20 首 Mock + 筛选/改判/导入导出',
            },
            {
              phase: 'Phase 2',
              title: 'AI 批量解析',
              state: 'done',
              detail: 'OpenAI 兼容接口 · 分批打标 · 严格校验 · 防幻觉提示词 · 人工结果保护',
            },
            {
              phase: 'Phase 3',
              title: '网易云闭环',
              state: 'done',
              detail: '扫码登录 → 拉取歌单 → Dry Run → 限流新建并写入',
            },
            {
              phase: 'Phase 4',
              title: 'QQ 音乐桥接',
              state: 'done',
              detail: 'qq-music-cli 子进程适配器 · 拉取与安全写入',
            },
          ].map((row, index) => (
            <div
              key={row.phase}
              className={cn(
                'flex items-center gap-3 px-3.5 py-2.5',
                index % 2 === 1 && 'bg-white/[0.015]',
              )}
            >
              <span
                className={cn(
                  'inline-flex h-5 w-[62px] shrink-0 items-center justify-center rounded-[4px] font-mono text-[9.5px] font-medium tracking-wide',
                  row.state === 'done'
                    ? 'bg-positive/12 text-positive'
                    : row.state === 'next'
                      ? 'bg-midnight/15 text-midnight'
                      : 'bg-white/[0.04] text-ink-4',
                )}
              >
                {row.phase}
              </span>
              <span className="w-[120px] shrink-0 text-[12px] font-medium text-ink-2">
                {row.title}
              </span>
              <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-4">{row.detail}</span>
              {row.state === 'done' ? (
                <Check size={13} strokeWidth={2.2} className="shrink-0 text-positive" />
              ) : row.state === 'next' ? (
                <Clock3 size={13} strokeWidth={2} className="shrink-0 text-midnight" />
              ) : (
                <KeyRound size={12} strokeWidth={2} className="shrink-0 text-ink-4/50" />
              )}
            </div>
          ))}
        </div>
      </div>

      {loginTarget ? (
        <QrLoginDialog
          open={loginTarget !== null}
          platform={loginTarget}
          platformName={PLATFORM_META[loginTarget].name}
          onClose={() => setLoginTarget(null)}
          onSuccess={() => {
            setLoginTarget(null);
            void reload();
          }}
        />
      ) : null}
    </div>
  );
}
