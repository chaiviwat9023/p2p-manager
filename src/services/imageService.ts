import { convertFileSrc, isTauri } from '@tauri-apps/api/core';
import {
  dbClient,
  updateStockSku,
  type DbClient,
  type StockSkuRow,
} from '../db';

interface LoadedImageSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

function computeTargetDimensions(
  width: number,
  height: number,
  maxDimension: number,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    throw new Error('Image has invalid dimensions.');
  }
  const longestSide = Math.max(width, height);
  if (longestSide <= maxDimension) {
    return { width, height };
  }
  const scale = maxDimension / longestSide;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

async function loadWithImageElement(file: Blob): Promise<LoadedImageSource> {
  if (typeof Image === 'undefined' || typeof URL === 'undefined') {
    throw new Error('Image decoding is not supported in this environment.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('Failed to decode image file.'));
      element.src = objectUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    return {
      source: img,
      width,
      height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

async function loadImageSource(file: Blob): Promise<LoadedImageSource> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => {
          if (typeof bitmap.close === 'function') {
            bitmap.close();
          }
        },
      };
    } catch {
      // Fall back to HTMLImageElement if createImageBitmap fails for this blob/browser
    }
  }

  return loadWithImageElement(file);
}

async function encodeCanvasToWebP(
  source: CanvasImageSource,
  width: number,
  height: number,
  quality: number,
): Promise<Uint8Array> {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to initialize 2D canvas context.');
    }
    ctx.drawImage(source, 0, 0, width, height);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (!result) {
            reject(new Error('Failed to encode WebP image from canvas.'));
            return;
          }
          resolve(result);
        },
        'image/webp',
        quality,
      );
    });

    const buffer = await blob.arrayBuffer();
    return new Uint8Array(buffer);
  }

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to initialize OffscreenCanvas 2D context.');
    }
    ctx.drawImage(source, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
    const buffer = await blob.arrayBuffer();
    return new Uint8Array(buffer);
  }

  throw new Error('Canvas image encoding is not available in this environment.');
}

/**
 * Resizes an image blob client-side so its longest side is at most `maxDimension` pixels
 * and encodes the output as WebP bytes.
 */
export async function resizeImageToWebP(
  file: Blob,
  maxDimension = 1024,
  quality = 0.85,
): Promise<Uint8Array> {
  if (maxDimension <= 0 || !Number.isFinite(maxDimension)) {
    throw new Error('maxDimension must be a positive number.');
  }

  const loaded = await loadImageSource(file);
  try {
    const target = computeTargetDimensions(loaded.width, loaded.height, maxDimension);
    return await encodeCanvasToWebP(loaded.source, target.width, target.height, quality);
  } finally {
    loaded.cleanup();
  }
}

/**
 * Resizes an image file to WebP, saves it under `<appDataDir>/images/sku_<id>.webp`,
 * and updates `stock_skus.image_rel_path`.
 */
export async function uploadStockSkuImage(
  skuId: number,
  file: File | Blob,
  db: DbClient = dbClient,
): Promise<{ relPath: string; stockSku: StockSkuRow }> {
  const bytes = await resizeImageToWebP(file);
  const relPath = await db.saveSkuImage(skuId, bytes);
  const stockSku = await updateStockSku(skuId, { image_rel_path: relPath }, db);
  return { relPath, stockSku };
}

/**
 * Deletes a Stock SKU's local WebP file (if present) and clears `stock_skus.image_rel_path`.
 */
export async function removeStockSkuImage(
  skuId: number,
  relPath: string,
  db: DbClient = dbClient,
): Promise<StockSkuRow> {
  if (relPath && relPath.trim().length > 0) {
    await db.deleteSkuImage(relPath);
  }
  return updateStockSku(skuId, { image_rel_path: null }, db);
}

function joinAppDataPath(appDataDir: string, relPath: string): string {
  const separator = appDataDir.includes('\\') && !appDataDir.includes('/') ? '\\' : '/';
  const base = appDataDir.replace(/[\\/]+$/, '');
  const rel = relPath.replace(/^[\\/]+/, '').replace(/[\\/]+/g, separator);
  return `${base}${separator}${rel}`;
}

/**
 * Returns true when running inside the Tauri desktop WebView runtime.
 */
export function isTauriRuntime(): boolean {
  return (
    isTauri() ||
    (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window)
  );
}

/**
 * Resolves a stored relative image path (`images/sku_42.webp`) to a Tauri asset URL.
 * Returns `null` when no image path is set or when running outside Tauri.
 */
export function resolveImageUrl(
  relPath: string | null,
  appDataDir: string | null,
): string | null {
  if (!relPath || !appDataDir) return null;
  const trimmedRel = relPath.trim();
  const trimmedDir = appDataDir.trim();
  if (trimmedRel.length === 0 || trimmedDir.length === 0) return null;

  if (!isTauriRuntime()) {
    return null;
  }

  return convertFileSrc(joinAppDataPath(trimmedDir, trimmedRel));
}
