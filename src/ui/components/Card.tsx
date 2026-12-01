import type { ReactNode } from 'react';

export interface CardProps {
  children: ReactNode;
  title?: string;
  subtitle?: string;
  actions?: ReactNode;
  padding?: 'none' | 'sm' | 'md' | 'lg';
  className?: string;
}

const PADDING_CLASSES: Record<NonNullable<CardProps['padding']>, string> = {
  none: '',
  sm: 'p-4',
  md: 'p-5',
  lg: 'p-6',
};

/**
 * Clean elevated surface container with crisp borders and optional header bar.
 */
export function Card({
  children,
  title,
  subtitle,
  actions,
  padding = 'md',
  className = '',
}: CardProps) {
  const hasHeader = Boolean(title || subtitle || actions);

  return (
    <section
      className={`rounded-xl border border-stone-200 bg-white shadow-xs ${className}`}
    >
      {hasHeader && (
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-200 px-5 py-4">
          <div className="min-w-0">
            {title && (
              <h2 className="text-base font-semibold text-slate-900 leading-snug">
                {title}
              </h2>
            )}
            {subtitle && (
              <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>
            )}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={PADDING_CLASSES[padding]}>{children}</div>
    </section>
  );
}
