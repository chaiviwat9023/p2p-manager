import { normalizeMatchKey } from '../core/normalization';
import { dbClient, type DbClient } from './client';
import type { ColorAliasRow, SkuAliasMatchType, SkuAliasRow } from './types';

export async function listSkuAliases(db: DbClient = dbClient): Promise<SkuAliasRow[]> {
  return db.select<SkuAliasRow>(
    `SELECT id, channel, match_type, raw_value_norm, product_id, created_at
     FROM sku_aliases
     ORDER BY id ASC`,
  );
}

export async function upsertSkuAlias(
  input: {
    channel: string | null;
    match_type: SkuAliasMatchType;
    raw_value_norm: string;
    product_id: number;
  },
  db: DbClient = dbClient,
): Promise<SkuAliasRow> {
  const channel =
    input.channel != null && input.channel.normalize('NFC').trim().length > 0
      ? input.channel.normalize('NFC').trim()
      : null;
  const rawValueNorm = normalizeMatchKey(input.raw_value_norm);
  if (!rawValueNorm) {
    throw new Error('raw_value_norm must not be empty');
  }

  const existing = await db.select<SkuAliasRow>(
    `SELECT id, channel, match_type, raw_value_norm, product_id, created_at
     FROM sku_aliases
     WHERE COALESCE(channel, '*') = COALESCE(?, '*')
       AND match_type = ?
       AND raw_value_norm = ?`,
    [channel, input.match_type, rawValueNorm],
  );

  let rowId: number;
  if (existing.length > 0) {
    rowId = existing[0].id;
    await db.execute(
      `UPDATE sku_aliases SET product_id = ? WHERE id = ?`,
      [input.product_id, rowId],
    );
  } else {
    const res = await db.execute(
      `INSERT INTO sku_aliases (channel, match_type, raw_value_norm, product_id)
       VALUES (?, ?, ?, ?)`,
      [channel, input.match_type, rawValueNorm, input.product_id],
    );
    rowId = res.last_insert_rowid;
  }

  const rows = await db.select<SkuAliasRow>(
    `SELECT id, channel, match_type, raw_value_norm, product_id, created_at
     FROM sku_aliases
     WHERE id = ?`,
    [rowId],
  );
  if (!rows[0]) {
    throw new Error('Failed to load upserted SKU alias');
  }
  return rows[0];
}

export async function deleteSkuAlias(
  id: number,
  db: DbClient = dbClient,
): Promise<void> {
  await db.execute(`DELETE FROM sku_aliases WHERE id = ?`, [id]);
}

export async function listColorAliases(
  db: DbClient = dbClient,
): Promise<ColorAliasRow[]> {
  return db.select<ColorAliasRow>(
    `SELECT id, raw_variation_norm, color, created_at
     FROM color_aliases
     ORDER BY id ASC`,
  );
}

export async function upsertColorAlias(
  input: { raw_variation_norm: string; color: string },
  db: DbClient = dbClient,
): Promise<ColorAliasRow> {
  const rawVariationNorm = normalizeMatchKey(input.raw_variation_norm);
  if (!rawVariationNorm) {
    throw new Error('raw_variation_norm must not be empty');
  }
  const color = String(input.color ?? '').normalize('NFC').trim();
  if (!color) {
    throw new Error('color must not be empty');
  }

  await db.execute(
    `INSERT INTO color_aliases (raw_variation_norm, color)
     VALUES (?, ?)
     ON CONFLICT(raw_variation_norm) DO UPDATE SET color = excluded.color`,
    [rawVariationNorm, color],
  );

  const rows = await db.select<ColorAliasRow>(
    `SELECT id, raw_variation_norm, color, created_at
     FROM color_aliases
     WHERE raw_variation_norm = ?`,
    [rawVariationNorm],
  );
  if (!rows[0]) {
    throw new Error('Failed to load upserted Color alias');
  }
  return rows[0];
}

export async function deleteColorAlias(
  id: number,
  db: DbClient = dbClient,
): Promise<void> {
  await db.execute(`DELETE FROM color_aliases WHERE id = ?`, [id]);
}
