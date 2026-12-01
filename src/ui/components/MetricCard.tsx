import type { ReactNode } from 'react';

export interface MetricCardProps {
  label: string;
  value: ReactNode;
  subtitle?: string;
  icon?: ReactNode;
  badge?: ReactNode;
  tone?: 'default' | 'accent' | 'warning' | 'danger' | 'success';
  className?: string;
}

const TONE_CLASSES: Record<NonNullable<MetricCardProps['tone']>, string> = {
  default: 'border-stone-200 bg-white',
  accent: 'border-slate-300 bg-slate-50/70',
  warning: 'border-amber-200 bg-amber-50/50',
  danger: 'border-rose-200 bg-rose-50/50',
  success: 'border-emerald-200 bg-emerald-50/50',
};

/**
 * KPI summary card with tabular numerals and optional secondary hint or badge.
 */
export function MetricCard({
  label,
  value,
  subtitle,
  icon,
  badge,
  tone = 'default',
  className = '',
}: MetricCardProps) {
  return (
    <div
      className={`rounded-xl border p-4 shadow-xs ${TONE_CLASSES[tone]} ${className}`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        {icon && <div className="text-slate-400">{icon}</div>}
      </div>

      <div className="mt-2 flex items-baseline justify-between gap-2">
        <div className="tabular-nums text-2xl font-semibold tracking-tight text-slate-900">
          {value}
        </div>
        {badge}
      </div>

      {subtitle && (
        <p className="mt-1.5 text-xs text-slate-500 leading-snug">{subtitle}</p>
      )}
    </div>
  );
}
