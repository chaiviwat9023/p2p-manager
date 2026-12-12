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

const VALUE_TONE_CLASSES: Record<NonNullable<MetricCardProps['tone']>, string> = {
  default: 'text-slate-950',
  accent: 'text-teal-700',
  warning: 'text-amber-700',
  danger: 'text-rose-700',
  success: 'text-teal-700',
};

/**
 * Restrained KPI block with tabular numerals and clean hierarchy (no decorative icon tiles).
 */
export function MetricCard({
  label,
  value,
  subtitle,
  badge,
  trend,
  tone = 'default',
  className = '',
}: MetricCardProps) {
  return (
    <div
      className={`rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs ${className}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-500 leading-snug">
          {label}
        </span>
        {(badge || trend) && (
          <div className="flex items-center gap-1.5">
            {trend}
            {badge}
          </div>
        )}
      </div>

      <div
        className={`tabular-nums mt-2 text-2xl font-semibold tracking-[-0.02em] ${VALUE_TONE_CLASSES[tone]}`}
      >
        {value}
      </div>

      {subtitle && (
        <p className="mt-1.5 text-xs text-slate-400 leading-snug">{subtitle}</p>
      )}
    </div>
  );
}
