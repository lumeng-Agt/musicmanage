import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import type { Toast } from '@/hooks/useLibrary';
import { cn } from '@/lib/utils';

const TONE = {
  success: { icon: CheckCircle2, className: 'text-positive' },
  error: { icon: AlertCircle, className: 'text-danger' },
  info: { icon: Info, className: 'text-midnight' },
} as const;

export function Toaster({
  toasts,
  onDismiss,
}: {
  toasts: Toast[];
  onDismiss: (id: number) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-5 left-1/2 z-[60] flex w-[min(420px,calc(100vw-40px))] -translate-x-1/2 flex-col gap-2"
    >
      {toasts.map((toast) => {
        const tone = TONE[toast.tone];
        const Icon = tone.icon;
        return (
          <div
            key={toast.id}
            className={cn(
              'animate-rise pointer-events-auto flex items-start gap-2.5 rounded-[10px] border border-line-strong',
              'bg-overlay/95 px-3.5 py-2.5 shadow-[0_16px_40px_-16px_rgba(0,0,0,0.9)] backdrop-blur',
            )}
          >
            <Icon size={15} strokeWidth={2} className={cn('mt-px shrink-0', tone.className)} />
            <div className="min-w-0 flex-1">
              <p className="text-[12.5px] font-medium text-ink">{toast.title}</p>
              {toast.detail ? (
                <p className="mt-0.5 text-[11.5px] leading-relaxed break-words text-ink-3">
                  {toast.detail}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => onDismiss(toast.id)}
              className="mt-px flex size-5 shrink-0 items-center justify-center rounded text-ink-4 hover:text-ink"
            >
              <X size={12} strokeWidth={2.4} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
