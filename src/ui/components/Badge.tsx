import type { ReactNode } from 'react';

export type BadgeVariant = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent';
export type BadgeSize = 'sm' | 'md';

export interface BadgeProps {
  children: ReactNode;
  variant?: BadgeVariant;
  size?: BadgeSize;
  dot?: boolean;
  className?: string;
}

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  neutral: 'bg-slate-100 text-slate-700 border-slate-200/90',
  success: 'bg-emerald-50 text-emerald-800 border-emerald-200/90',
  accent: 'bg-emerald-600 text-white border-emerald-700/20',
  warning: 'bg-amber-50 text-amber-800 border-amber-200/90',
  danger: 'bg-rose-50 text-rose-800 border-rose-200/90',
  info: 'bg-sky-50 text-sky-800 border-sky-200/90',
};

const DOT_CLASSES: Record<BadgeVariant, string> = {
  neutral: 'bg-slate-500',
  success: 'bg-emerald-600',
  accent: 'bg-emerald-200',
  warning: 'bg-amber-500',
  danger: 'bg-rose-600',
  info: 'bg-sky-600',
};

const SIZE_CLASSES: Record<BadgeSize, string> = {
  sm: 'px-2 py-0.5 text-xs',
  md: 'px-2.5 py-1 text-xs',
};

/**
 * Compact status pill with AA-accessible semantic tone variants and optional status dot.
 */
export function Badge({
  children,
  variant = 'neutral',
  size = 'sm',
  dot = false,
  className = '',
}: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border font-medium leading-tight whitespace-nowrap ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
    >
      {dot && (
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASSES[variant]}`}
          aria-hidden="true"
        />
      )}
      {children}
    </span>
  );
}
