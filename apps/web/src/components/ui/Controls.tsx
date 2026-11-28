import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** 顶栏上的分段导航 */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: string; icon?: ReactNode; badge?: number }>;
}) {
  return (
    <div
      role="tablist"
      className="flex items-center gap-0.5 rounded-[9px] border border-line bg-inset/60 p-0.5"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'relative inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12.5px] font-medium',
              'transition-colors duration-150',
              active
                ? 'bg-raised text-ink shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]'
                : 'text-ink-3 hover:text-ink-2',
            )}
          >
            {option.icon}
            {option.label}
            {option.badge ? (
              <span className="ml-0.5 rounded-full bg-white/[0.08] px-1.5 font-mono text-[10px] text-ink-2 tnum">
                {option.badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** 开关：受控，带无障碍角色 */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full border transition-colors duration-200',
        checked ? 'border-midnight/50 bg-midnight/70' : 'border-line bg-white/[0.06]',
        disabled && 'pointer-events-none opacity-40',
      )}
    >
      <span
        className={cn(
          'absolute size-[16px] rounded-full bg-white shadow-sm transition-transform duration-200',
          'ease-[cubic-bezier(0.23,1,0.32,1)]',
          checked ? 'translate-x-[19px]' : 'translate-x-[3px]',
        )}
      />
    </button>
  );
}

/** 表单项容器：标签在左，控件在右的可读间距 */
export function Field({
  label,
  hint,
  children,
  htmlFor,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  htmlFor?: string;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-[12px] font-medium text-ink-2">
        {label}
      </label>
      {children}
      {hint ? <p className="text-[11.5px] leading-relaxed text-ink-4">{hint}</p> : null}
    </div>
  );
}

/** 统计小卡：数值大、标签小、单位弱化，避免「三个一样的灰盒子」 */
export function StatTile({
  label,
  value,
  hint,
  tone = 'default',
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: 'default' | 'warn' | 'good';
}) {
  const toneClass =
    tone === 'warn' ? 'text-caution' : tone === 'good' ? 'text-positive' : 'text-ink';
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="font-mono text-[10px] tracking-[0.12em] text-ink-4 uppercase">{label}</span>
      <span className={cn('text-[22px] leading-none font-semibold tnum', toneClass)}>{value}</span>
      {hint ? <span className="text-[11px] text-ink-4">{hint}</span> : null}
    </div>
  );
}
