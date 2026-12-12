import type { ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  actions?: ReactNode;
  tabs?: ReactNode;
  className?: string;
}

/**
 * Clean page-level header bar with Thai title, optional subtitle, right-aligned actions,
 * and optional inline sub-tab bar (no decorative uppercase eyebrows).
 */
export function PageHeader({
  title,
  subtitle,
  badge,
  actions,
  tabs,
  className = '',
}: PageHeaderProps) {
  return (
    <header className={`border-b border-slate-200/80 pb-4 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-[-0.02em] text-slate-950 leading-tight">
              {title}
            </h1>
            {badge}
          </div>
          {subtitle && (
            <p className="mt-1 text-sm text-slate-500 leading-relaxed max-w-[70ch]">
              {subtitle}
            </p>
          )}
        </div>
        {actions && (
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        )}
      </div>

      {tabs && <div className="mt-4">{tabs}</div>}
    </header>
  );
}
