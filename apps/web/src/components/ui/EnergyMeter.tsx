import type { EnergyLevel } from '@musicmanage/shared';
import { cn } from '@/lib/utils';

/**
 * 能量条：五格刻度。已经点亮的格子数 = 能量值。
 * 颜色跟随父级 currentColor，由所在场景决定。
 */
export function EnergyMeter({
  value,
  size = 'md',
  showValue = false,
  className,
}: {
  value?: EnergyLevel;
  size?: 'sm' | 'md';
  showValue?: boolean;
  className?: string;
}) {
  const cells = [1, 2, 3, 4, 5] as const;
  return (
    <span className={cn('inline-flex items-center gap-1.5', className)}>
      <span
        className={cn('flex gap-[3px]', size === 'sm' ? 'w-[52px]' : 'w-[64px]')}
        role="img"
        aria-label={value ? `能量 ${value} / 5` : '能量未标注'}
      >
        {cells.map((cell) => (
          <span
            key={cell}
            className={cn('h-[10px] flex-1 rounded-[2px] transition-colors duration-200')}
            style={{
              background:
                value && cell <= value ? 'currentColor' : 'rgba(255,255,255,0.075)',
              opacity: value && cell <= value ? (cell === value ? 1 : 0.55) : 1,
            }}
          />
        ))}
      </span>
      {showValue ? (
        <span className="w-[10px] font-mono text-[11px] leading-none text-ink-3 tnum">
          {value ?? '–'}
        </span>
      ) : null}
    </span>
  );
}
