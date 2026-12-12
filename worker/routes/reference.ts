import { Hono } from 'hono';
import { z } from 'zod';
import {
  DEFAULT_PATTERN,
  normalizePattern,
} from '../../src/core/normalization';
import {
  badRequest,
  inUse,
  isSqliteForeignKeyError,
  parseJsonBody,
} from '../lib/errors';
import type { AppEnv } from '../types';

const CreateReferenceSchema = z.object({
  name: z.string().trim().min(1, 'Name must not be empty.'),
});

const NameRowSchema = z.object({
  name: z.string(),
});

const CountRowSchema = z.object({
  cnt: z.number(),
});

function normalizeLabel(value: string): string {
  return value.normalize('NFC').trim();
}

function extractNames(rows: unknown[]): string[] {
  const names: string[] = [];
  for (const row of rows) {
    const parsed = NameRowSchema.safeParse(row);
    if (parsed.success) {
      names.push(parsed.data.name);
    }
  }
  return names;
}

function extractCount(row: unknown): number {
  const parsed = CountRowSchema.safeParse(row);
  return parsed.success ? parsed.data.cnt : 0;
}

export const referenceRoutes = new Hono<AppEnv>();

// --- Channels ---

referenceRoutes.get('/channels', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT name FROM channels ORDER BY name ASC`,
  ).all();
  return c.json({ channels: extractNames(results) });
});

referenceRoutes.post('/channels', async (c) => {
  const body = await parseJsonBody(c, CreateReferenceSchema);
  if (!body.ok) {
    return body.response;
  }
  const normalized = normalizeLabel(body.data.name);
  if (!normalized) {
    return badRequest(c, 'Channel name must not be empty.');
  }

  await c.env.DB.prepare(`INSERT OR IGNORE INTO channels (name) VALUES (?)`)
    .bind(normalized)
    .run();

  return c.json({ name: normalized }, 201);
});

referenceRoutes.delete('/channels/:name', async (c) => {
  const normalized = normalizeLabel(c.req.param('name'));
  if (!normalized) {
    return badRequest(c, 'Channel name must not be empty.');
  }

  const [batchRef, lineRef, moveRef, aliasRef] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM import_batches WHERE channel = ?`,
    ).bind(normalized),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM sale_lines WHERE channel = ?`,
    ).bind(normalized),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM stock_movements WHERE channel = ?`,
    ).bind(normalized),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM sku_aliases WHERE channel = ?`,
    ).bind(normalized),
  ]);

  const totalRefs =
    extractCount(batchRef?.results[0]) +
    extractCount(lineRef?.results[0]) +
    extractCount(moveRef?.results[0]) +
    extractCount(aliasRef?.results[0]);

  if (totalRefs > 0) {
    return inUse(
      c,
      `Channel "${normalized}" cannot be deleted because it is referenced by ${totalRefs} record(s).`,
    );
  }

  try {
    await c.env.DB.prepare(`DELETE FROM channels WHERE name = ?`)
      .bind(normalized)
      .run();
  } catch (err) {
    if (isSqliteForeignKeyError(err)) {
      return inUse(
        c,
        `Channel "${normalized}" cannot be deleted because it is still in use.`,
      );
    }
    throw err;
  }

  return c.json({ deleted: normalized });
});

// --- Patterns ---

referenceRoutes.get('/patterns', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT name, created_at FROM patterns ORDER BY created_at ASC, name ASC`,
  ).all();
  return c.json({ patterns: extractNames(results) });
});

referenceRoutes.post('/patterns', async (c) => {
  const body = await parseJsonBody(c, CreateReferenceSchema);
  if (!body.ok) {
    return body.response;
  }
  const normalized = normalizePattern(body.data.name);

  await c.env.DB.prepare(`INSERT OR IGNORE INTO patterns (name) VALUES (?)`)
    .bind(normalized)
    .run();

  return c.json({ name: normalized }, 201);
});

referenceRoutes.delete('/patterns/:name', async (c) => {
  const normalized = normalizePattern(c.req.param('name'));
  if (normalized === DEFAULT_PATTERN) {
    return badRequest(
      c,
      `Default pattern "${DEFAULT_PATTERN}" cannot be deleted.`,
    );
  }

  const refRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM products WHERE pattern = ?`,
  )
    .bind(normalized)
    .first();

  const refCount = extractCount(refRow);
  if (refCount > 0) {
    return inUse(
      c,
      `Pattern "${normalized}" cannot be deleted because it is referenced by ${refCount} product(s).`,
    );
  }

  try {
    await c.env.DB.prepare(`DELETE FROM patterns WHERE name = ?`)
      .bind(normalized)
      .run();
  } catch (err) {
    if (isSqliteForeignKeyError(err)) {
      return inUse(
        c,
        `Pattern "${normalized}" cannot be deleted because it is still in use.`,
      );
    }
    throw err;
  }

  return c.json({ deleted: normalized });
});

// --- Colors ---

referenceRoutes.get('/colors', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT name, created_at FROM colors ORDER BY created_at ASC, name ASC`,
  ).all();
  return c.json({ colors: extractNames(results) });
});

referenceRoutes.post('/colors', async (c) => {
  const body = await parseJsonBody(c, CreateReferenceSchema);
  if (!body.ok) {
    return body.response;
  }
  const normalized = normalizeLabel(body.data.name);
  if (!normalized) {
    return badRequest(c, 'Color name must not be empty.');
  }

  await c.env.DB.prepare(`INSERT OR IGNORE INTO colors (name) VALUES (?)`)
    .bind(normalized)
    .run();

  return c.json({ name: normalized }, 201);
});

referenceRoutes.delete('/colors/:name', async (c) => {
  const normalized = normalizeLabel(c.req.param('name'));
  if (!normalized) {
    return badRequest(c, 'Color name must not be empty.');
  }

  const refRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM stock_skus WHERE color = ?`,
  )
    .bind(normalized)
    .first();

  const refCount = extractCount(refRow);
  if (refCount > 0) {
    return inUse(
      c,
      `Color "${normalized}" cannot be deleted because it is referenced by ${refCount} stock SKU(s).`,
    );
  }

  try {
    await c.env.DB.prepare(`DELETE FROM colors WHERE name = ?`)
      .bind(normalized)
      .run();
  } catch (err) {
    if (isSqliteForeignKeyError(err)) {
      return inUse(
        c,
        `Color "${normalized}" cannot be deleted because it is still in use.`,
      );
    }
    throw err;
  }

  return c.json({ deleted: normalized });
});
