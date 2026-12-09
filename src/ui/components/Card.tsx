import type { ReactNode } from 'react';

export interface CardProps {
  children: ReactNode;
  title?: string;
  subtitle?: string;
  headerBadge?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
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
 * Clean elevated workbench surface container with crisp 1px borders and optional header/footer bars.
 */
export function Card({
  children,
  title,
  subtitle,
  headerBadge,
  actions,
  footer,
  padding = 'md',
  className = '',
}: CardProps) {
  const hasHeader = Boolean(title || subtitle || headerBadge || actions);

  return (
    <section
      className={`rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${className}`}
    >
      {hasHeader && (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {title && (
                <h2 className="text-[15px] font-semibold text-slate-900 leading-snug">
                  {title}
                </h2>
              )}
              {headerBadge}
            </div>
            {subtitle && (
              <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>
            )}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={PADDING_CLASSES[padding]}>{children}</div>
      {footer && (
        <footer className="border-t border-slate-200/80 bg-slate-50/70 px-5 py-3 rounded-b-xl">
          {footer}
        </footer>
      )}
    </section>
  );
}
