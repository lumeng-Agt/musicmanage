import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from './Button';

/**
 * 用原生 <dialog> 承载模态：焦点陷阱、Esc 关闭、惰性背景都由平台提供，
 * 不需要自己实现一套 a11y 行为。
 */
export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = 'lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const handleCancel = useCallback(
    (event: Event) => {
      event.preventDefault();
      onClose();
    },
    [onClose],
  );

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.addEventListener('cancel', handleCancel);
    return () => dialog.removeEventListener('cancel', handleCancel);
  }, [handleCancel]);

  const widths = { sm: 'max-w-[400px]', md: 'max-w-[520px]', lg: 'max-w-[680px]', xl: 'max-w-[860px]' };

  if (!open) return null;

  return createPortal(
    <dialog
      ref={ref}
      onClick={(event) => {
        // 点击遮罩层关闭（内容区停止冒泡）
        if (event.target === ref.current) onClose();
      }}
      className={cn(
        'fixed inset-0 z-50 m-auto w-[calc(100vw-32px)] rounded-[16px] p-0',
        'border border-line-strong bg-surface text-ink',
        'shadow-[0_32px_80px_-24px_rgba(0,0,0,0.9),0_0_0_1px_rgba(255,255,255,0.04)]',
        'backdrop:bg-black/70 backdrop:backdrop-blur-[2px]',
        widths[width],
      )}
    >
      <div className="flex max-h-[min(84vh,760px)] flex-col">
        <header className="flex items-start justify-between gap-4 border-b border-line px-6 py-5">
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
            {description ? (
              <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3">{description}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="-mr-2 -mt-1 flex size-8 shrink-0 items-center justify-center rounded-[7px] text-ink-3 transition-colors hover:bg-white/[0.06] hover:text-ink"
          >
            <X size={16} strokeWidth={1.8} />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>

        {footer ? (
          <footer className="flex items-center justify-end gap-2 border-t border-line bg-raised/40 px-6 py-4">
            {footer}
          </footer>
        ) : null}
      </div>
    </dialog>,
    document.body,
  );
}

/** 二次确认：所有破坏性/对外部平台有影响的动作都必须走这里 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'primary',
  busy,
  onConfirm,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      width="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? '执行中…' : confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Modal>
  );
}

/** 轻量弹出面板（下拉筛选等），点击外部关闭 */
export function Popover({
  trigger,
  children,
  align = 'start',
  className,
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  children: (props: { close: () => void }) => ReactNode;
  align?: 'start' | 'end';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative">
      {trigger({ open, toggle: () => setOpen((v) => !v) })}
      {open ? (
        <div
          className={cn(
            'animate-rise absolute top-[calc(100%+6px)] z-40 min-w-[190px] rounded-[10px] border border-line-strong bg-overlay p-1.5',
            'shadow-[0_18px_44px_-16px_rgba(0,0,0,0.85)]',
            align === 'end' ? 'right-0' : 'left-0',
            className,
          )}
        >
          {children({ close: () => setOpen(false) })}
        </div>
      ) : null}
    </div>
  );
}
