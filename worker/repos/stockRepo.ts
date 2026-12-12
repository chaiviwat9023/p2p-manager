import { z } from 'zod';
import {
  ApiError,
  isSqliteForeignKeyError,
  isSqliteUniqueError,
} from '../lib/errors';

export const MovementTypeSchema = z.enum(['ยกมา', 'รับเข้า', 'ขาย', 'ปรับลด']);
export type MovementType = z.infer<typeof MovementTypeSchema>;

const ProductStatusSchema = z.enum(['active', 'inactive']);

export const CurrentStockRowSchema = z.object({
  stock_sku_id: z.number().int(),
  product_id: z.number().int(),
  product_code: z.string(),
  pattern: z.string(),
  color: z.string(),
  sku_code: z.string(),
  is_custom_sku: z.number().int(),
  low_stock_threshold: z.number().int(),
  current_stock: z.number(),
  last_opening_at: z.string().nullable(),
  image_rel_path: z.string().nullable(),
  status: ProductStatusSchema,
  note: z.string(),
  version: z.number().int(),
  product_name: z.string(),
  unit_cost: z.number().nullable(),
  sale_price: z.number().nullable(),
  product_status: ProductStatusSchema,
});
export type CurrentStockRow = z.infer<typeof CurrentStockRowSchema>;

export const StockLedgerEntryRowSchema = z.object({
  source_type: z.enum(['manual', 'marketplace']),
  source_id: z.number().int(),
  stock_sku_id: z.number().int(),
  movement_type: MovementTypeSchema,
  channel: z.string().nullable(),
  signed_qty: z.number(),
  occurred_at: z.string(),
  note: z.string(),
  created_by: z.number().int().nullable(),
  created_by_name: z.string().nullable(),
  product_id: z.number().int(),
  product_code: z.string(),
  pattern: z.string(),
  product_name: z.string(),
  color: z.string(),
  sku_code: z.string(),
  is_custom_sku: z.number().int(),
  image_rel_path: z.string().nullable(),
  voided_at: z.string().nullable(),
  voided_by: z.number().int().nullable(),
  voided_by_name: z.string().nullable(),
});
export type StockLedgerEntryRow = z.infer<typeof StockLedgerEntryRowSchema>;

export const StockMovementRowSchema = z.object({
  id: z.number().int(),
  stock_sku_id: z.number().int(),
  movement_type: MovementTypeSchema,
  quantity: z.number().int(),
  sign: z.union([z.literal(1), z.literal(-1)]),
  channel: z.string().nullable(),
  occurred_at: z.string(),
  note: z.string(),
  voided_at: z.string().nullable(),
  void_reason: z.string().nullable(),
  created_by: z.number().int().nullable(),
  created_by_name: z.string().nullable(),
  voided_by: z.number().int().nullable(),
  voided_by_name: z.string().nullable(),
  created_at: z.string(),
});
export type StockMovementRow = z.infer<typeof StockMovementRowSchema>;

export interface RecordStockMovementInput {
  stock_sku_id: number;
  movement_type: MovementType;
  quantity: number;
  channel?: string | null;
  occurred_at: string;
  note?: string;
}

const MOVEMENT_SIGNS: Record<MovementType, 1 | -1> = {
  'ยกมา': 1,
  'รับเข้า': 1,
  'ขาย': -1,
  'ปรับลด': -1,
};

const ISO_DATE_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/;

const ExistingMovementStatusSchema = z.object({
  id: z.number().int(),
  voided_at: z.string().nullable(),
});

function parseRows<T>(schema: z.ZodType<T>, rows: unknown[]): T[] {
  const parsed: T[] = [];
  for (const row of rows) {
    const result = schema.safeParse(row);
    if (!result.success) {
      throw new ApiError({
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'Unexpected database row shape.',
      });
    }
    parsed.push(result.data);
  }
  return parsed;
}

/**
 * Normalizes an Opening Balance ('ยกมา') timestamp to UTC day granularity
 * (`YYYY-MM-DDT00:00:00.000Z`) so `idx_unique_opening_balance` enforces
 * one active opening balance per SKU per calendar date.
 */
export function normalizeOpeningBalanceDate(raw: string): string | null {
  const trimmed = raw.normalize('NFC').trim();
  const match = ISO_DATE_PREFIX_RE.exec(trimmed);
  if (!match) {
    return null;
  }

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  return `${match[1]}-${match[2]}-${match[3]}T00:00:00.000Z`;
}

export async function listCurrentStock(
  db: D1Database,
): Promise<CurrentStockRow[]> {
  const { results } = await db
    .prepare(
      `SELECT
         vcs.stock_sku_id,
         vcs.product_id,
         vcs.product_code,
         vcs.pattern,
         vcs.color,
         vcs.sku_code,
         vcs.is_custom_sku,
         vcs.low_stock_threshold,
         vcs.current_stock,
         vcs.last_opening_at,
         ss.image_rel_path,
         ss.status,
         ss.note,
         ss.version,
         p.name AS product_name,
         p.unit_cost,
         p.sale_price,
         p.status AS product_status
       FROM v_current_stock vcs
       JOIN stock_skus ss ON ss.id = vcs.stock_sku_id
       JOIN products p ON p.id = vcs.product_id
       ORDER BY vcs.product_code ASC, vcs.pattern ASC, vcs.color ASC`,
    )
    .all();

  return parseRows(CurrentStockRowSchema, results);
}

export async function listStockLedger(
  db: D1Database,
  options: { skuId?: number; limit?: number } = {},
): Promise<StockLedgerEntryRow[]> {
  const safeLimit =
    options.limit !== undefined &&
    Number.isInteger(options.limit) &&
    options.limit > 0
      ? Math.min(options.limit, 1000)
      : 200;

  const baseSelect = `
    SELECT
      vl.source_type,
      vl.source_id,
      vl.stock_sku_id,
      vl.movement_type,
      vl.channel,
      vl.signed_qty,
      vl.occurred_at,
      vl.note,
      vl.created_by,
      cu.display_name AS created_by_name,
      ss.product_id,
      p.product_code,
      p.pattern,
      p.name AS product_name,
      ss.color,
      ss.sku_code,
      ss.is_custom_sku,
      ss.image_rel_path,
      sm.voided_at,
      sm.voided_by,
      vu.display_name AS voided_by_name
    FROM v_stock_ledger vl
    JOIN stock_skus ss ON ss.id = vl.stock_sku_id
    JOIN products p ON p.id = ss.product_id
    LEFT JOIN stock_movements sm
      ON vl.source_type = 'manual' AND sm.id = vl.source_id
    LEFT JOIN users cu ON cu.id = vl.created_by
    LEFT JOIN users vu ON vu.id = sm.voided_by`;

  if (options.skuId !== undefined) {
    const { results } = await db
      .prepare(
        `${baseSelect}
         WHERE vl.stock_sku_id = ?
           AND (vl.source_type != 'manual' OR sm.voided_at IS NULL)
         ORDER BY vl.occurred_at DESC, vl.source_id DESC
         LIMIT ?`,
      )
      .bind(options.skuId, safeLimit)
      .all();

    return parseRows(StockLedgerEntryRowSchema, results);
  }

  const { results } = await db
    .prepare(
      `${baseSelect}
       WHERE vl.source_type != 'manual' OR sm.voided_at IS NULL
       ORDER BY vl.occurred_at DESC, vl.source_id DESC
       LIMIT ?`,
    )
    .bind(safeLimit)
    .all();

  return parseRows(StockLedgerEntryRowSchema, results);
}

async function getStockMovementById(
  db: D1Database,
  id: number,
): Promise<StockMovementRow> {
  const row = await db
    .prepare(
      `SELECT
         sm.id,
         sm.stock_sku_id,
         sm.movement_type,
         sm.quantity,
         sm.sign,
         sm.channel,
         sm.occurred_at,
         sm.note,
         sm.voided_at,
         sm.void_reason,
         sm.created_by,
         cu.display_name AS created_by_name,
         sm.voided_by,
         vu.display_name AS voided_by_name,
         sm.created_at
       FROM stock_movements sm
       LEFT JOIN users cu ON cu.id = sm.created_by
       LEFT JOIN users vu ON vu.id = sm.voided_by
       WHERE sm.id = ?`,
    )
    .bind(id)
    .first();

  const parsed = StockMovementRowSchema.safeParse(row);
  if (!parsed.success) {
    throw new ApiError({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: `Failed to load stock movement ${id}.`,
    });
  }
  return parsed.data;
}

export async function recordStockMovement(
  db: D1Database,
  input: RecordStockMovementInput,
  actorUserId: number,
): Promise<StockMovementRow> {
  const sign = MOVEMENT_SIGNS[input.movement_type];

  const rawOccurredAt = input.occurred_at.normalize('NFC').trim();
  if (!rawOccurredAt) {
    throw new ApiError({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'occurred_at must not be empty.',
    });
  }

  let occurredAt = rawOccurredAt;
  if (input.movement_type === 'ยกมา') {
    const normalizedDate = normalizeOpeningBalanceDate(rawOccurredAt);
    if (!normalizedDate) {
      throw new ApiError({
        status: 400,
        code: 'VALIDATION_ERROR',
        message:
          "occurred_at for Opening Balance ('ยกมา') must start with a valid YYYY-MM-DD date.",
      });
    }
    occurredAt = normalizedDate;
  }

  const channelTrimmed =
    input.channel != null ? input.channel.normalize('NFC').trim() : '';
  const channel = channelTrimmed.length > 0 ? channelTrimmed : null;

  if (input.movement_type === 'ขาย' && channel === null) {
    throw new ApiError({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: "channel is required when movement_type is 'ขาย'.",
    });
  }

  const note = (input.note ?? '').normalize('NFC').trim();

  let insertResult: D1Result;
  try {
    insertResult = await db
      .prepare(
        `INSERT INTO stock_movements (
           stock_sku_id,
           movement_type,
           quantity,
           sign,
           channel,
           occurred_at,
           note,
           created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.stock_sku_id,
        input.movement_type,
        input.quantity,
        sign,
        channel,
        occurredAt,
        note,
        actorUserId,
      )
      .run();
  } catch (err) {
    if (input.movement_type === 'ยกมา' && isSqliteUniqueError(err)) {
      throw new ApiError({
        status: 409,
        code: 'DUPLICATE_OPENING_BALANCE',
        message: `An Opening Balance ('ยกมา') already exists for Stock SKU ${input.stock_sku_id} on ${occurredAt.slice(0, 10)}.`,
      });
    }
    if (isSqliteForeignKeyError(err)) {
      throw new ApiError({
        status: 400,
        code: 'BAD_REQUEST',
        message: 'Referenced stock_sku_id or channel does not exist.',
      });
    }
    throw err;
  }

  const insertedId = insertResult.meta.last_row_id;
  if (typeof insertedId !== 'number' || !Number.isInteger(insertedId)) {
    throw new ApiError({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Failed to determine inserted stock movement ID.',
    });
  }

  return getStockMovementById(db, insertedId);
}

export async function voidStockMovement(
  db: D1Database,
  id: number,
  voidReason: string,
  actorUserId: number,
): Promise<StockMovementRow> {
  const reason = voidReason.normalize('NFC').trim();

  const updateResult = await db
    .prepare(
      `UPDATE stock_movements
       SET voided_at = datetime('now'),
           void_reason = ?,
           voided_by = ?
       WHERE id = ?
         AND voided_at IS NULL`,
    )
    .bind(reason, actorUserId, id)
    .run();

  if ((updateResult.meta.changes ?? 0) === 0) {
    const existingRow = await db
      .prepare(`SELECT id, voided_at FROM stock_movements WHERE id = ?`)
      .bind(id)
      .first();

    const parsedExisting = ExistingMovementStatusSchema.safeParse(existingRow);
    if (!parsedExisting.success) {
      throw new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: `Stock movement ${id} not found.`,
      });
    }

    throw new ApiError({
      status: 409,
      code: 'CONFLICT',
      message: `Stock movement ${id} is already voided.`,
    });
  }

  return getStockMovementById(db, id);
}
