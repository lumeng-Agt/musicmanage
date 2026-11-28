import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/utils';

type Variant = 'primary' | 'surface' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

const VARIANTS: Record<Variant, string> = {
  // 主操作用近白色，避免和五个场景色抢注意力
  primary:
    'bg-ink text-void hover:bg-white border border-transparent shadow-[inset_0_-1px_0_rgba(0,0,0,0.18)]',
  surface: 'bg-raised text-ink border border-line hover:bg-overlay hover:border-line-strong',
  ghost: 'bg-transparent text-ink-2 border border-transparent hover:bg-white/[0.05] hover:text-ink',
  danger: 'bg-danger/12 text-danger border border-danger/30 hover:bg-danger/18',
};

const SIZES: Record<Size, string> = {
  sm: 'h-8 px-3 text-[12.5px] gap-1.5 rounded-[7px]',
  md: 'h-9 px-3.5 text-[13px] gap-2 rounded-[8px]',
  lg: 'h-11 px-5 text-[14px] gap-2 rounded-[10px]',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  trailing?: ReactNode;
  block?: boolean;
}

export function Button({
  variant = 'surface',
  size = 'md',
  icon,
  trailing,
  block,
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex select-none items-center justify-center font-medium whitespace-nowrap',
        'transition-[background-color,color,border-color,transform,opacity] duration-150',
        'active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40',
        VARIANTS[variant],
        SIZES[size],
        block && 'w-full',
        className,
      )}
      {...rest}
    >
      {icon ? <span className="flex shrink-0 items-center">{icon}</span> : null}
      {children}
      {trailing ? <span className="flex shrink-0 items-center">{trailing}</span> : null}
    </button>
  );
}

export function IconButton({
  label,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex size-8 items-center justify-center rounded-[7px] text-ink-3',
        'transition-colors duration-150 hover:bg-white/[0.06] hover:text-ink',
        'disabled:pointer-events-none disabled:opacity-40',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
