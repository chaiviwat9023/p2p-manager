import { Hono } from 'hono';
import {
  badRequest,
  handleApiError,
  notFound,
  parsePositiveIntParam,
  validationError,
} from '../lib/errors';
import { updateStockSkuImage } from '../repos/catalogRepo';
import type { AppEnv } from '../types';

const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
const IMAGE_KEY_REGEX = /^skus\/\d+\/[0-9a-f-]+\.(webp|jpg)$/;

interface DetectedImageFormat {
  ext: 'webp' | 'jpg';
  contentType: 'image/webp' | 'image/jpeg';
}

function detectImageFormat(bytes: Uint8Array): DetectedImageFormat | null {
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return { ext: 'webp', contentType: 'image/webp' };
  }

  // JPEG: FF D8 FF
  if (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }

  return null;
}

function matchesIfNoneMatch(
  headerValue: string | undefined,
  httpEtag: string,
): boolean {
  if (!headerValue) {
    return false;
  }
  const normalizedTarget = httpEtag.trim();
  for (const part of headerValue.split(',')) {
    const token = part.trim();
    if (token === '*') {
      return true;
    }
    const stripped = token.startsWith('W/') ? token.slice(2).trim() : token;
    if (stripped === normalizedTarget) {
      return true;
    }
  }
  return false;
}

export const imageRoutes = new Hono<AppEnv>();

imageRoutes.post('/stock-skus/:id/image', async (c) => {
  const skuId = parsePositiveIntParam(c.req.param('id'));
  if (skuId === null) {
    return badRequest(c, 'Invalid Stock SKU ID.');
  }

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return badRequest(c, 'Invalid multipart/form-data request.');
  }

  const versionEntry = formData.get('version');
  if (typeof versionEntry !== 'string') {
    return validationError(c, 'version field is required.');
  }
  const expectedVersion = parsePositiveIntParam(versionEntry.trim());
  if (expectedVersion === null) {
    return validationError(c, 'version must be a positive integer.');
  }

  const fileEntry = formData.get('file');
  if (!(fileEntry instanceof File)) {
    return validationError(c, 'file field is required.');
  }

  if (fileEntry.size === 0) {
    return badRequest(c, 'Image file must not be empty.');
  }
  if (fileEntry.size > MAX_IMAGE_BYTES) {
    return badRequest(c, 'Image file exceeds the 2 MB maximum size.');
  }

  const buffer = await fileEntry.arrayBuffer();
  if (buffer.byteLength === 0) {
    return badRequest(c, 'Image file must not be empty.');
  }
  if (buffer.byteLength > MAX_IMAGE_BYTES) {
    return badRequest(c, 'Image file exceeds the 2 MB maximum size.');
  }

  const format = detectImageFormat(new Uint8Array(buffer));
  if (!format) {
    return badRequest(
      c,
      'Unsupported image format. Only WebP and JPEG images are accepted.',
    );
  }

  const newKey = `skus/${skuId}/${crypto.randomUUID()}.${format.ext}`;
  await c.env.R2.put(newKey, buffer, {
    httpMetadata: {
      contentType: format.contentType,
    },
  });

  try {
    const { sku, previousImageRelPath } = await updateStockSkuImage(
      c.env.DB,
      skuId,
      newKey,
      expectedVersion,
      c.var.currentUser.id,
    );

    if (previousImageRelPath && previousImageRelPath !== newKey) {
      c.executionCtx.waitUntil(c.env.R2.delete(previousImageRelPath));
    }

    return c.json({ sku, image_rel_path: newKey });
  } catch (err) {
    // Clean up newly uploaded R2 object immediately on version conflict or other D1 failure.
    await c.env.R2.delete(newKey);
    return handleApiError(c, err);
  }
});

imageRoutes.delete('/stock-skus/:id/image', async (c) => {
  const skuId = parsePositiveIntParam(c.req.param('id'));
  if (skuId === null) {
    return badRequest(c, 'Invalid Stock SKU ID.');
  }

  const versionRaw = c.req.query('version');
  if (versionRaw === undefined) {
    return validationError(c, 'version query parameter is required.');
  }
  const expectedVersion = parsePositiveIntParam(versionRaw.trim());
  if (expectedVersion === null) {
    return validationError(c, 'version query parameter must be a positive integer.');
  }

  try {
    const { sku, previousImageRelPath } = await updateStockSkuImage(
      c.env.DB,
      skuId,
      null,
      expectedVersion,
      c.var.currentUser.id,
    );

    if (previousImageRelPath) {
      await c.env.R2.delete(previousImageRelPath);
    }

    return c.json({ sku });
  } catch (err) {
    return handleApiError(c, err);
  }
});

imageRoutes.get('/images/:key{.+}', async (c) => {
  const key = c.req.param('key');
  if (!IMAGE_KEY_REGEX.test(key)) {
    return badRequest(c, 'Invalid image key.');
  }

  const object = await c.env.R2.get(key);
  if (!object) {
    return notFound(c, 'Image not found.');
  }

  const headers = new Headers();
  const contentType =
    object.httpMetadata?.contentType ??
    (key.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', 'private, no-cache');
  headers.set('ETag', object.httpEtag);
  headers.set('X-Content-Type-Options', 'nosniff');

  if (matchesIfNoneMatch(c.req.header('if-none-match'), object.httpEtag)) {
    await object.body.cancel();
    return new Response(null, { status: 304, headers });
  }

  return new Response(object.body, { status: 200, headers });
});
