import { useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { resolveImageUrl } from '../../services';

export interface SkuThumbnailProps {
  imageRelPath: string | null;
  appDataDir: string | null;
  alt: string;
  size?: 'sm' | 'md' | 'lg';
  cacheKey?: string | number;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<SkuThumbnailProps['size']>, string> = {
  sm: 'h-10 w-10',
  md: 'h-12 w-12',
  lg: 'h-16 w-16',
};

/**
 * Renders a resized local WebP Stock SKU thumbnail via Tauri asset URL with a clean placeholder fallback.
 */
export function SkuThumbnail({
  imageRelPath,
  appDataDir,
  alt,
  size = 'md',
  cacheKey,
  className = '',
}: SkuThumbnailProps) {
  const [failed, setFailed] = useState(false);
  const resolved = resolveImageUrl(imageRelPath, appDataDir);
  const src =
    resolved && cacheKey !== undefined
      ? `${resolved}?v=${encodeURIComponent(String(cacheKey))}`
      : resolved;

  if (!src || failed) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center rounded-lg border border-slate-200/90 bg-slate-100/90 text-slate-400 ${SIZE_CLASSES[size]} ${className}`}
        title={imageRelPath ? 'ไม่สามารถโหลดรูปภาพได้' : 'ยังไม่มีรูปภาพ'}
      >
        <ImageIcon className="h-4 w-4" aria-hidden="true" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      className={`shrink-0 rounded-lg border border-slate-200/90 bg-white object-cover ${SIZE_CLASSES[size]} ${className}`}
    />
  );
}
