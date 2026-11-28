import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, QrCode, RefreshCw, Smartphone } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { SectionLabel } from '@/components/ui/Badge';

type QrState = 'loading' | 'ready' | 'scanned' | 'confirmed' | 'expired' | 'error';

const POLL_INTERVAL = 2000;

/**
 * 扫码登录弹窗。
 *
 * 二维码由服务端适配器生成（网易云走开源库的官方扫码流程），
 * 前端只负责展示 base64 与轮询状态——不接触任何加密细节。
 */
export function QrLoginDialog({
  open,
  platform,
  platformName,
  onClose,
  onSuccess,
}: {
  open: boolean;
  platform: 'netease' | 'qq';
  platformName: string;
  onClose: () => void;
  onSuccess: (nickname?: string) => void;
}) {
  const [state, setState] = useState<QrState>('loading');
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const pollTimer = useRef<number | null>(null);
  const countdownTimer = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (pollTimer.current !== null) {
      window.clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
    if (countdownTimer.current !== null) {
      window.clearInterval(countdownTimer.current);
      countdownTimer.current = null;
    }
  }, []);

  const startLogin = useCallback(async () => {
    clearTimers();
    setState('loading');
    setError(null);
    setQr(null);
    setSeconds(0);

    try {
      const result = await api.platformLogin(platform);
      if (result.mode === 'direct') {
        setState('confirmed');
        onSuccess(result.login?.nickname);
        return;
      }
      setQr(result.qrBase64 ?? null);
      setState('ready');
      setSeconds(result.expiresInSeconds ?? 300);

      // 倒计时：过期后停止轮询并提示刷新
      countdownTimer.current = window.setInterval(() => {
        setSeconds((prev) => {
          if (prev <= 1) {
            clearTimers();
            setState('expired');
            return 0;
          }
          return prev - 1;
        });
      }, 1000);

      // 轮询扫码状态
      pollTimer.current = window.setInterval(async () => {
        try {
          const poll = await api.platformPoll(platform);
          if (poll.status === 'scanned') setState('scanned');
          if (poll.status === 'expired') {
            clearTimers();
            setState('expired');
          }
          if (poll.status === 'confirmed') {
            clearTimers();
            setState('confirmed');
            window.setTimeout(() => onSuccess(poll.login?.nickname), 500);
          }
        } catch (err) {
          clearTimers();
          setState('error');
          setError((err as Error).message);
        }
      }, POLL_INTERVAL);
    } catch (err) {
      setState('error');
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    }
  }, [platform, clearTimers, onSuccess]);

  useEffect(() => {
    if (open) void startLogin();
    return clearTimers;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, platform]);

  const mmss = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`登录 ${platformName}`}
      description="扫码在手机上完成授权。凭证只保存在本机的服务端，不会上传到任何第三方。"
      width="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          {(state === 'expired' || state === 'error') && (
            <Button variant="surface" onClick={() => void startLogin()}>
              重新生成二维码
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col items-center gap-4 py-2">
        <div
          className={cn(
            'relative flex size-[220px] items-center justify-center overflow-hidden rounded-[12px] border bg-white p-2.5',
            state === 'error' ? 'border-danger/40' : 'border-line-strong',
          )}
        >
          {state === 'loading' ? (
            <div className="flex flex-col items-center gap-2 text-ink-4">
              <Loader2 size={20} className="animate-spin" />
              <span className="text-[11.5px]">正在生成二维码…</span>
            </div>
          ) : null}

          {qr && (state === 'ready' || state === 'scanned' || state === 'confirmed') ? (
            <img
              src={`data:image/png;base64,${qr}`}
              alt={`${platformName} 登录二维码`}
              className={cn(
                'size-full object-contain transition-opacity duration-200',
                state === 'scanned' && 'opacity-25',
                state === 'confirmed' && 'opacity-15',
              )}
            />
          ) : null}

          {/* 已扫码待确认 / 已确认 / 过期 的覆盖层 */}
          {state === 'scanned' ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/85">
              <Smartphone size={22} className="text-[#111]" strokeWidth={1.8} />
              <span className="text-[12px] font-medium text-[#111]">已扫码，请在手机上确认</span>
            </div>
          ) : null}

          {state === 'confirmed' ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/92">
              <CheckCircle2 size={26} className="text-[#16a34a]" strokeWidth={1.9} />
              <span className="text-[12px] font-medium text-[#111]">登录成功</span>
            </div>
          ) : null}

          {state === 'expired' ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/92">
              <QrCode size={24} className="text-[#666]" strokeWidth={1.6} />
              <span className="text-[12px] font-medium text-[#111]">二维码已过期</span>
              <button
                type="button"
                onClick={() => void startLogin()}
                className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] text-[#0a66c2] hover:underline"
              >
                <RefreshCw size={11} />
                刷新
              </button>
            </div>
          ) : null}

          {state === 'error' ? (
            <div className="flex flex-col items-center gap-2 px-3 text-center">
              <span className="text-[11.5px] leading-relaxed text-[#b42318]">{error}</span>
            </div>
          ) : null}
        </div>

        <div className="flex flex-col items-center gap-1.5">
          {state === 'ready' ? (
            <>
              <span className="text-[12px] text-ink-2">打开 {platformName} App，扫描上方二维码</span>
              <span className="font-mono text-[11px] text-ink-4 tnum">剩余 {mmss}</span>
            </>
          ) : null}
          {state === 'scanned' ? (
            <span className="text-[12px] text-ink-2">已扫描，请确认登录</span>
          ) : null}
          {state === 'confirmed' ? (
            <span className="text-[12px] text-positive">登录成功，正在同步账号信息…</span>
          ) : null}
        </div>

        <div className="w-full rounded-[9px] border border-line bg-raised/40 px-3 py-2.5">
          <SectionLabel>为什么扫码走本地服务端</SectionLabel>
          <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-3">
            浏览器直接请求音乐平台会被跨域拦截，登录 Cookie 也会暴露给页面脚本。
            因此登录与写入都经由本机的 API 进程完成，加密与签名交由成熟开源库处理，
            本项目不手写任何加密逻辑。
          </p>
        </div>
      </div>
    </Modal>
  );
}
