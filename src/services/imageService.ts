import {
  deleteStockSkuImage,
  uploadStockSkuImageFile,
  type StockSkuRow,
} from '../api/client';

export interface EncodedImage {
  blob: Blob;
  contentType: 'image/webp' | 'image/jpeg';
  ext: 'webp' | 'jpg';
}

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

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number,
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (!result) {
          reject(new Error(`Failed to encode ${mimeType} image from canvas.`));
          return;
        }
        resolve(result);
      },
      mimeType,
      quality,
    );
  });
}

async function encodeCanvasForUpload(
  source: CanvasImageSource,
  width: number,
  height: number,
  quality: number,
): Promise<EncodedImage> {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to initialize 2D canvas context.');
    }
    ctx.drawImage(source, 0, 0, width, height);

    const webpBlob = await canvasToBlob(canvas, 'image/webp', quality);
    if (webpBlob.type === 'image/webp') {
      return { blob: webpBlob, contentType: 'image/webp', ext: 'webp' };
    }

    // Safari / WebKit silently falls back to image/png when image/webp encoding is unsupported.
    // Re-encode explicitly as JPEG so the Worker magic-byte check accepts it.
    const jpegBlob = await canvasToBlob(canvas, 'image/jpeg', quality);
    return { blob: jpegBlob, contentType: 'image/jpeg', ext: 'jpg' };
  }

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to initialize OffscreenCanvas 2D context.');
    }
    ctx.drawImage(source, 0, 0, width, height);

    const webpBlob = await canvas.convertToBlob({
      type: 'image/webp',
      quality,
    });
    if (webpBlob.type === 'image/webp') {
      return { blob: webpBlob, contentType: 'image/webp', ext: 'webp' };
    }

    const jpegBlob = await canvas.convertToBlob({
      type: 'image/jpeg',
      quality,
    });
    return { blob: jpegBlob, contentType: 'image/jpeg', ext: 'jpg' };
  }

  throw new Error('Canvas image encoding is not available in this environment.');
}

/**
 * Resizes an image blob client-side so its longest side is at most `maxDimension` pixels.
 * Encodes as WebP (quality 0.85), falling back to JPEG (quality 0.85) if the browser
 * (e.g. iOS Safari) produces `image/png` instead of `image/webp`.
 */
export async function resizeImageForUpload(
  file: Blob,
  maxDimension = 1024,
  quality = 0.85,
): Promise<EncodedImage> {
  if (maxDimension <= 0 || !Number.isFinite(maxDimension)) {
    throw new Error('maxDimension must be a positive number.');
  }

  const loaded = await loadImageSource(file);
  try {
    const target = computeTargetDimensions(
      loaded.width,
      loaded.height,
      maxDimension,
    );
    return await encodeCanvasForUpload(
      loaded.source,
      target.width,
      target.height,
      quality,
    );
  } finally {
    loaded.cleanup();
  }
}

/**
 * Resizes an image file on `<canvas>` (WebP with Safari JPEG fallback) and uploads it via
 * `POST /api/stock-skus/:id/image` with optimistic-locking `version`.
 */
export async function uploadStockSkuImage(
  skuId: number,
  file: File | Blob,
  version: number,
): Promise<{ relPath: string; stockSku: StockSkuRow }> {
  const encoded = await resizeImageForUpload(file);
  const result = await uploadStockSkuImageFile(
    skuId,
    encoded.blob,
    version,
    `sku-${skuId}.${encoded.ext}`,
  );
  return {
    relPath: result.image_rel_path,
    stockSku: result.sku,
  };
}

/**
 * Deletes a Stock SKU's image from R2 and clears `stock_skus.image_rel_path` via
 * `DELETE /api/stock-skus/:id/image?version=<n>`.
 */
export async function removeStockSkuImage(
  skuId: number,
  version: number,
): Promise<StockSkuRow> {
  return deleteStockSkuImage(skuId, version);
}

/**
 * Resolves a stored R2 relative image path (`skus/<id>/<uuid>.webp`) to its authenticated API URL.
 */
export function resolveImageUrl(relPath: string | null): string | null {
  if (!relPath) {
    return null;
  }
  const normalized = relPath.trim().replace(/^\/+/, '');
  if (normalized.length === 0) {
    return null;
  }
  return `/api/images/${normalized}`;
}
