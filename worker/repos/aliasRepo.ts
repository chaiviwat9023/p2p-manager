import { z } from 'zod';
import { normalizeMatchKey } from '../../src/core/normalization';
import type { SkuAliasMatchType } from '../../src/core/types';
import {
  ApiError,
  isSqliteForeignKeyError,
} from '../lib/errors';

const SkuAliasRowSchema = z.object({
  id: z.number().int().positive(),
  channel: z.string().nullable(),
  match_type: z.enum(['seller_sku', 'product_name']),
  raw_value_norm: z.string(),
  stock_sku_id: z.number().int().positive(),
  created_by: z.number().int().positive().nullable(),
  created_by_name: z.string().nullable().optional(),
  created_at: z.string(),
});

export type SkuAliasRow = z.infer<typeof SkuAliasRowSchema>;

export interface UpsertSkuAliasInput {
  channel: string | null;
  matchType: SkuAliasMatchType;
  rawValue: string;
  stockSkuId: number;
  createdBy: number;
}

export function normalizeAliasChannel(channel: string | null | undefined): string | null {
  if (channel == null) {
    return null;
  }
  const trimmed = channel.normalize('NFC').trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeAliasRawValue(rawValue: string): string {
  const normalized = normalizeMatchKey(rawValue);
  if (normalized.length === 0) {
    throw new ApiError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'raw_value_norm must not be empty.',
    });
  }
  return normalized;
}

export function buildUpsertSkuAliasStatement(
  db: D1Database,
  input: UpsertSkuAliasInput,
): D1PreparedStatement {
  const channel = normalizeAliasChannel(input.channel);
  const rawValueNorm = normalizeAliasRawValue(input.rawValue);

  return db
    .prepare(
      `INSERT INTO sku_aliases (channel, match_type, raw_value_norm, stock_sku_id, created_by)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(COALESCE(channel, '*'), match_type, raw_value_norm) DO UPDATE SET
         stock_sku_id = excluded.stock_sku_id,
         created_by = excluded.created_by
       RETURNING id, channel, match_type, raw_value_norm, stock_sku_id, created_by, created_at`,
    )
    .bind(channel, input.matchType, rawValueNorm, input.stockSkuId, input.createdBy);
}

export function parseSkuAliasRow(raw: unknown): SkuAliasRow | null {
  const parsed = SkuAliasRowSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export async function listSkuAliases(db: D1Database): Promise<SkuAliasRow[]> {
  const { results } = await db
    .prepare(
      `SELECT
         sa.id,
         sa.channel,
         sa.match_type,
         sa.raw_value_norm,
         sa.stock_sku_id,
         sa.created_by,
         u.display_name AS created_by_name,
         sa.created_at
       FROM sku_aliases sa
       LEFT JOIN users u ON u.id = sa.created_by
       ORDER BY sa.id ASC`,
    )
    .all();

  const aliases: SkuAliasRow[] = [];
  for (const row of results) {
    const parsed = SkuAliasRowSchema.safeParse(row);
    if (parsed.success) {
      aliases.push(parsed.data);
    }
  }
  return aliases;
}

export async function upsertSkuAlias(
  db: D1Database,
  input: UpsertSkuAliasInput,
): Promise<SkuAliasRow> {
  const stmt = buildUpsertSkuAliasStatement(db, input);

  let rawRow: unknown;
  try {
    rawRow = await stmt.first();
  } catch (err) {
    if (isSqliteForeignKeyError(err)) {
      throw new ApiError({
        status: 400,
        code: 'BAD_REQUEST',
        message: 'Referenced Stock SKU or Channel does not exist.',
      });
    }
    throw err;
  }

  const parsed = SkuAliasRowSchema.safeParse(rawRow);
  if (!parsed.success) {
    throw new ApiError({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Failed to load upserted SKU alias.',
    });
  }
  return parsed.data;
}

export async function deleteSkuAlias(
  db: D1Database,
  id: number,
): Promise<boolean> {
  const result = await db
    .prepare(`DELETE FROM sku_aliases WHERE id = ?`)
    .bind(id)
    .run();
  return (result.meta.changes ?? 0) > 0;
}
