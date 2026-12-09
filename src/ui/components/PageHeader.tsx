import type { ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  eyebrow?: string;
  badge?: ReactNode;
  actions?: ReactNode;
  tabs?: ReactNode;
  className?: string;
}

/**
 * Consistent page-level header bar with title, optional eyebrow/subtitle, right-aligned toolbar actions,
 * and optional inline sub-tab bar.
 */
export function PageHeader({
  title,
  subtitle,
  eyebrow,
  badge,
  actions,
  tabs,
  className = '',
}: PageHeaderProps) {
  return (
    <header className={`border-b border-slate-200/90 pb-4 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          {eyebrow && (
            <p className="mb-1 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
              {eyebrow}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[22px] font-semibold tracking-tight text-slate-900 leading-tight">
              {title}
            </h1>
            {badge}
          </div>
          {subtitle && (
            <p className="mt-1 text-sm text-slate-600 leading-relaxed">{subtitle}</p>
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
