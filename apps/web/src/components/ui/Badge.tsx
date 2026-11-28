import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Chip({
  children,
  active,
  onClick,
  tone = 'neutral',
  className,
  title,
}: {
  children: ReactNode;
  active?: boolean;
  onClick?: () => void;
  tone?: 'neutral' | 'accent';
  className?: string;
  title?: string;
}) {
  const Comp = onClick ? 'button' : 'span';
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      title={title}
      aria-pressed={onClick ? Boolean(active) : undefined}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-medium',
        'transition-colors duration-150',
        active
          ? tone === 'accent'
            ? 'border-midnight/50 bg-midnight/20 text-ink'
            : 'border-line-strong bg-white/[0.09] text-ink'
          : 'border-line bg-transparent text-ink-3',
        onClick && !active && 'hover:border-line-strong hover:text-ink-2',
        onClick && 'cursor-pointer',
        className,
      )}
    >
      {children}
    </Comp>
  );
}

export function Dot({ className }: { className?: string }) {
  return <span className={cn('size-[5px] shrink-0 rounded-full', className)} aria-hidden />;
}

export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'font-mono text-[10px] font-medium tracking-[0.14em] text-ink-4 uppercase',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-[4px] border border-line bg-inset px-1.5 py-0.5 font-mono text-[10px] text-ink-3">
      {children}
    </kbd>
  );
}
