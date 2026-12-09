import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Pencil } from 'lucide-react';

export interface SkuCodePillProps {
  skuCode: string;
  isCustom?: boolean;
  size?: 'sm' | 'md';
  copyable?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<SkuCodePillProps['size']>, string> = {
  sm: 'px-2 py-0.5 text-xs gap-1.5',
  md: 'px-2.5 py-1 text-[13px] gap-2',
};

/**
 * Monospace standardized SKU badge (e.g. `3941-ช้าง-ดำ`) with optional custom-SKU indicator
 * and 1-click clipboard copy with brief Thai confirmation feedback.
 */
export function SkuCodePill({
  skuCode,
  isCustom = false,
  size = 'sm',
  copyable = true,
  className = '',
}: SkuCodePillProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  async function handleCopy(event: React.MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(skuCode);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = skuCode;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopied(true);
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1800);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  }

  return (
    <span
      className={`inline-flex max-w-full items-center rounded-md border font-mono font-medium tracking-tight transition-colors ${
        isCustom
          ? 'border-amber-200/90 bg-amber-50/70 text-slate-900'
          : 'border-slate-200 bg-slate-100/80 text-slate-800'
      } ${SIZE_CLASSES[size]} ${className}`}
    >
      <span className="truncate select-all" title={skuCode}>
        {skuCode}
      </span>

      {isCustom && (
        <span
          className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-100/90 px-1 py-0.5 font-sans text-[10px] font-semibold text-amber-800"
          title="SKU กำหนดเอง (ไม่เปลี่ยนอัตโนมัติตามรหัสสินค้าหรือสี)"
        >
          <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
          กำหนดเอง
        </span>
      )}

      {copyable && (
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? `คัดลอก ${skuCode} แล้ว` : `คัดลอกรหัส SKU ${skuCode}`}
          title={copied ? 'คัดลอกแล้ว' : 'คัดลอก SKU'}
          className={`inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 font-sans text-[11px] font-medium transition-colors ${
            copied
              ? 'bg-emerald-100 text-emerald-800'
              : 'text-slate-500 hover:bg-white hover:text-slate-900'
          }`}
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-700" aria-hidden="true" />
              <span role="status" aria-live="polite">
                คัดลอกแล้ว
              </span>
            </>
          ) : (
            <Copy className="h-3 w-3" aria-hidden="true" />
          )}
        </button>
      )}
    </span>
  );
}
