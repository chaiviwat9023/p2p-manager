import type { ReactNode } from 'react';

export interface MetricCardProps {
  label: string;
  value: ReactNode;
  subtitle?: string;
  icon?: ReactNode;
  badge?: ReactNode;
  trend?: ReactNode;
  tone?: 'default' | 'accent' | 'warning' | 'danger' | 'success';
  className?: string;
}

const TONE_CLASSES: Record<NonNullable<MetricCardProps['tone']>, string> = {
  default: 'border-slate-200/90 bg-white',
  accent: 'border-emerald-200/90 bg-emerald-50/35',
  warning: 'border-amber-200/90 bg-amber-50/45',
  danger: 'border-rose-200/90 bg-rose-50/45',
  success: 'border-emerald-200/90 bg-emerald-50/45',
};

const ICON_TONE_CLASSES: Record<NonNullable<MetricCardProps['tone']>, string> = {
  default: 'bg-slate-100 text-slate-600',
  accent: 'bg-emerald-100/80 text-emerald-700',
  warning: 'bg-amber-100/80 text-amber-700',
  danger: 'bg-rose-100/80 text-rose-700',
  success: 'bg-emerald-100/80 text-emerald-700',
};

/**
 * KPI summary card with crisp tabular numerals, semantic surface tone, and icon chip.
 */
export function MetricCard({
  label,
  value,
  subtitle,
  icon,
  badge,
  trend,
  tone = 'default',
  className = '',
}: MetricCardProps) {
  return (
    <div
      className={`rounded-xl border p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors ${TONE_CLASSES[tone]} ${className}`}
    >
      <div className="flex items-start justify-between gap-2.5">
        <span className="text-xs font-medium text-slate-600 leading-snug">{label}</span>
        {icon && (
          <div
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${ICON_TONE_CLASSES[tone]}`}
            aria-hidden="true"
          >
            {icon}
          </div>
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-2">
        <div className="tabular-nums text-2xl font-semibold tracking-tight text-slate-900">
          {value}
        </div>
        {(badge || trend) && (
          <div className="flex items-center gap-1.5">
            {trend}
            {badge}
          </div>
        )}
      </div>

      {subtitle && (
        <p className="mt-1.5 text-xs text-slate-500 leading-snug">{subtitle}</p>
      )}
    </div>
  );
}
