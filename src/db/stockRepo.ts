import { dbClient, type DbClient } from './client';
import type {
  CurrentStockRow,
  MovementType,
  RecordStockMovementInput,
  StockLedgerEntryRow,
  StockMovementRow,
  UnallocatedColorWarning,
} from './types';

const MOVEMENT_SIGNS: Record<MovementType, 1 | -1> = {
  'ยกมา': 1,
  'ผลิต': 1,
  'ขาย': -1,
  'คืน': 1,
  'ปรับเพิ่ม': 1,
  'ปรับลด': -1,
};

export async function listCurrentStock(
  db: DbClient = dbClient,
): Promise<CurrentStockRow[]> {
  return db.select<CurrentStockRow>(
    `SELECT
       vcs.stock_sku_id,
       vcs.product_id,
       vcs.product_code,
       vcs.pattern,
       vcs.color,
       vcs.low_stock_threshold,
       vcs.current_stock,
       vcs.last_opening_at,
       ss.image_rel_path,
       ss.status,
       ss.note,
       p.name AS product_name,
       p.unit_cost,
       p.sale_price,
       p.status AS product_status
     FROM v_current_stock vcs
     JOIN stock_skus ss ON ss.id = vcs.stock_sku_id
     JOIN products p ON p.id = vcs.product_id
     ORDER BY vcs.product_code ASC, vcs.pattern ASC, vcs.color ASC`,
  );
}

export async function listStockLedger(
  stockSkuId?: number,
  limit = 200,
  db: DbClient = dbClient,
): Promise<StockLedgerEntryRow[]> {
  const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 200;
  if (stockSkuId !== undefined) {
    return db.select<StockLedgerEntryRow>(
      `SELECT
         vl.source_type,
         vl.source_id,
         vl.stock_sku_id,
         vl.movement_type,
         vl.channel,
         vl.signed_qty,
         vl.occurred_at,
         vl.note,
         ss.product_id,
         p.product_code,
         p.pattern,
         p.name AS product_name,
         ss.color,
         ss.image_rel_path,
         sm.voided_at
       FROM v_stock_ledger vl
       JOIN stock_skus ss ON ss.id = vl.stock_sku_id
       JOIN products p ON p.id = ss.product_id
       LEFT JOIN stock_movements sm
         ON vl.source_type = 'manual' AND sm.id = vl.source_id
       WHERE vl.stock_sku_id = ?
         AND (vl.source_type != 'manual' OR sm.voided_at IS NULL)
       ORDER BY vl.occurred_at DESC, vl.source_id DESC
       LIMIT ?`,
      [stockSkuId, safeLimit],
    );
  }

  return db.select<StockLedgerEntryRow>(
    `SELECT
       vl.source_type,
       vl.source_id,
       vl.stock_sku_id,
       vl.movement_type,
       vl.channel,
       vl.signed_qty,
       vl.occurred_at,
       vl.note,
       ss.product_id,
       p.product_code,
       p.pattern,
       p.name AS product_name,
       ss.color,
       ss.image_rel_path,
       sm.voided_at
     FROM v_stock_ledger vl
     JOIN stock_skus ss ON ss.id = vl.stock_sku_id
     JOIN products p ON p.id = ss.product_id
     LEFT JOIN stock_movements sm
       ON vl.source_type = 'manual' AND sm.id = vl.source_id
     WHERE vl.source_type != 'manual' OR sm.voided_at IS NULL
     ORDER BY vl.occurred_at DESC, vl.source_id DESC
     LIMIT ?`,
    [safeLimit],
  );
}

export async function listManualMovements(
  stockSkuId?: number,
  includeVoided = true,
  db: DbClient = dbClient,
): Promise<StockMovementRow[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (stockSkuId !== undefined) {
    conditions.push('stock_sku_id = ?');
    params.push(stockSkuId);
  }
  if (!includeVoided) {
    conditions.push('voided_at IS NULL');
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return db.select<StockMovementRow>(
    `SELECT
       id, stock_sku_id, movement_type, quantity, sign, channel,
       occurred_at, note, voided_at, void_reason, created_at
     FROM stock_movements
     ${whereClause}
     ORDER BY occurred_at DESC, id DESC`,
    params,
  );
}

export async function recordStockMovement(
  input: RecordStockMovementInput,
  db: DbClient = dbClient,
): Promise<StockMovementRow> {
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
    throw new Error('quantity must be a positive integer (> 0)');
  }

  const sign = MOVEMENT_SIGNS[input.movement_type];
  if (sign === undefined) {
    throw new Error(`Invalid movement_type: ${String(input.movement_type)}`);
  }

  const occurredAt = String(input.occurred_at ?? '').normalize('NFC').trim();
  if (!occurredAt) {
    throw new Error('occurred_at must not be empty');
  }

  const channelTrimmed =
    input.channel != null ? input.channel.normalize('NFC').trim() : '';
  const channel = channelTrimmed.length > 0 ? channelTrimmed : null;

  if (input.movement_type === 'ขาย' && channel === null) {
    throw new Error("channel is required when movement_type is 'ขาย'");
  }

  if (input.movement_type === 'ยกมา') {
    const existing = await db.select<{ id: number }>(
      `SELECT id
       FROM stock_movements
       WHERE stock_sku_id = ?
         AND movement_type = 'ยกมา'
         AND occurred_at = ?
         AND voided_at IS NULL
       LIMIT 1`,
      [input.stock_sku_id, occurredAt],
    );
    if (existing.length > 0) {
      throw new Error(
        `Duplicate Opening Balance ('ยกมา') already exists for stock SKU ${input.stock_sku_id} at ${occurredAt}`,
      );
    }
  }

  const note = (input.note ?? '').normalize('NFC').trim();
  const res = await db.execute(
    `INSERT INTO stock_movements (stock_sku_id, movement_type, quantity, sign, channel, occurred_at, note)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      input.stock_sku_id,
      input.movement_type,
      input.quantity,
      sign,
      channel,
      occurredAt,
      note,
    ],
  );

  const rows = await db.select<StockMovementRow>(
    `SELECT
       id, stock_sku_id, movement_type, quantity, sign, channel,
       occurred_at, note, voided_at, void_reason, created_at
     FROM stock_movements
     WHERE id = ?`,
    [res.last_insert_rowid],
  );
  if (!rows[0]) {
    throw new Error('Failed to load recorded stock movement');
  }
  return rows[0];
}

export async function voidStockMovement(
  id: number,
  voidReason: string,
  db: DbClient = dbClient,
): Promise<StockMovementRow> {
  const reason = String(voidReason ?? '').normalize('NFC').trim();
  const res = await db.execute(
    `UPDATE stock_movements
     SET voided_at = datetime('now'),
         void_reason = ?
     WHERE id = ?
       AND voided_at IS NULL`,
    [reason, id],
  );
  if (res.rows_affected === 0) {
    throw new Error(`Stock movement ${id} not found or already voided`);
  }

  const rows = await db.select<StockMovementRow>(
    `SELECT
       id, stock_sku_id, movement_type, quantity, sign, channel,
       occurred_at, note, voided_at, void_reason, created_at
     FROM stock_movements
     WHERE id = ?`,
    [id],
  );
  if (!rows[0]) {
    throw new Error(`Stock movement ${id} not found after voiding`);
  }
  return rows[0];
}

export async function listUnallocatedColorWarnings(
  db: DbClient = dbClient,
): Promise<UnallocatedColorWarning[]> {
  return db.select<UnallocatedColorWarning>(
    `SELECT
       p.id AS product_id,
       p.product_code,
       p.pattern,
       p.name AS product_name,
       COUNT(*) AS line_count,
       COALESCE(SUM(sl.net_quantity), 0) AS unallocated_units
     FROM sale_lines sl
     JOIN import_batches ib ON ib.id = sl.last_batch_id
     JOIN products p ON p.id = sl.product_id
     WHERE sl.product_id IS NOT NULL
       AND sl.stock_sku_id IS NULL
       AND sl.is_cancelled = 0
       AND sl.net_quantity > 0
       AND ib.affects_stock = 1
     GROUP BY p.id
     ORDER BY unallocated_units DESC, p.product_code ASC, p.pattern ASC`,
  );
}
