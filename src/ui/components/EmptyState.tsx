import type { ReactNode } from 'react';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

/**
 * Centered empty-state placeholder for tables, lists, and filtered views.
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className = '',
}: EmptyStateProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300/90 bg-slate-50/60 px-6 py-10 text-center ${className}`}
    >
      {icon && (
        <div
          className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-white text-slate-500 shadow-xs ring-1 ring-slate-200/90"
          aria-hidden="true"
        >
          {icon}
        </div>
      )}
      <p className="text-sm font-semibold text-slate-800">{title}</p>
      {description && (
        <p className="mt-1 max-w-md text-xs text-slate-500 leading-relaxed">
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
