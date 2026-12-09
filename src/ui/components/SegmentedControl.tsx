import type { ReactNode } from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
  ariaLabel?: string;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<SegmentedControlProps<string>['size']>, string> = {
  sm: 'px-2.5 py-1 text-xs',
  md: 'px-3.5 py-1.5 text-sm',
};

/**
 * Reusable pill switcher for view modes, time granularities, and inline sub-tabs.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = 'sm',
  ariaLabel,
  className = '',
}: SegmentedControlProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`inline-flex items-center gap-0.5 rounded-lg bg-slate-100 p-1 ring-1 ring-inset ring-slate-200/80 ${className}`}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={option.disabled}
            onClick={() => {
              if (!option.disabled && option.value !== value) {
                onChange(option.value);
              }
            }}
            className={`inline-flex items-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-all duration-150 disabled:cursor-not-allowed disabled:opacity-45 ${
              SIZE_CLASSES[size]
            } ${
              active
                ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200/90'
                : 'text-slate-600 hover:bg-white/60 hover:text-slate-900'
            }`}
          >
            {option.icon && (
              <span className="shrink-0" aria-hidden="true">
                {option.icon}
              </span>
            )}
            <span>{option.label}</span>
            {option.count !== undefined && (
              <span
                className={`tabular-nums rounded-full px-1.5 py-0.25 text-[11px] font-semibold leading-tight ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-200/80 text-slate-700'
                }`}
              >
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
