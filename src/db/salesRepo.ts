import type { AttentionIssueType } from '../core/types';
import { dbClient, type DbClient } from './client';
import type { AttentionLineRow, ImportBatchRow, SaleLineRow } from './types';

interface RawAttentionRow extends SaleLineRow {
  product_code: string | null;
  pattern: string | null;
  product_name: string | null;
  unit_cost: number | null;
  sale_price: number | null;
  sku_code: string | null;
  color: string | null;
}

function computeAttentionIssues(row: RawAttentionRow): AttentionIssueType[] {
  if (row.is_cancelled !== 0 || row.net_quantity <= 0) {
    return [];
  }

  if (row.stock_sku_id === null) {
    return ['unmatched_sku'];
  }
  if (row.unit_cost === null) {
    return ['missing_cost'];
  }
  return [];
}

export async function listImportBatches(
  db: DbClient = dbClient,
): Promise<ImportBatchRow[]> {
  return db.select<ImportBatchRow>(
    `SELECT id, source_type, channel, period_label, filename, affects_stock, row_count, imported_at
     FROM import_batches
     ORDER BY imported_at DESC, id DESC`,
  );
}

export async function deleteImportBatch(
  batchId: number,
  db: DbClient = dbClient,
): Promise<void> {
  // Detach any surviving lines originally created by an earlier batch before deleting this batch.
  await db.execute(
    `UPDATE sale_lines
     SET last_batch_id = created_batch_id
     WHERE last_batch_id = ? AND created_batch_id != ?`,
    [batchId, batchId],
  );
  await db.execute(`DELETE FROM import_batches WHERE id = ?`, [batchId]);
}

export async function listSaleLinesByBatch(
  batchId: number,
  db: DbClient = dbClient,
): Promise<SaleLineRow[]> {
  return db.select<SaleLineRow>(
    `SELECT
       id, created_batch_id, last_batch_id, channel, order_id, line_key,
       external_line_id, order_date, order_status_raw, is_cancelled,
       seller_sku_raw, product_name_raw, variation_raw,
       quantity, returned_qty, net_quantity, product_id, stock_sku_id,
       unit_cost_snapshot, manual_override,
       net_revenue, platform_fees, currency, updated_at
     FROM sale_lines
     WHERE last_batch_id = ? OR created_batch_id = ?
     ORDER BY id ASC`,
    [batchId, batchId],
  );
}

export async function listNeedsAttentionLines(
  filter?: AttentionIssueType,
  db: DbClient = dbClient,
): Promise<AttentionLineRow[]> {
  let issueClause = `(sl.stock_sku_id IS NULL OR p.unit_cost IS NULL)`;
  if (filter === 'unmatched_sku') {
    issueClause = `(sl.stock_sku_id IS NULL)`;
  } else if (filter === 'missing_cost') {
    issueClause = `(sl.stock_sku_id IS NOT NULL AND p.unit_cost IS NULL)`;
  }

  const rows = await db.select<RawAttentionRow>(
    `SELECT
       sl.id, sl.created_batch_id, sl.last_batch_id, sl.channel, sl.order_id, sl.line_key,
       sl.external_line_id, sl.order_date, sl.order_status_raw, sl.is_cancelled,
       sl.seller_sku_raw, sl.product_name_raw, sl.variation_raw,
       sl.quantity, sl.returned_qty, sl.net_quantity, sl.product_id, sl.stock_sku_id,
       sl.unit_cost_snapshot, sl.manual_override,
       sl.net_revenue, sl.platform_fees, sl.currency, sl.updated_at,
       p.product_code,
       p.pattern,
       p.name AS product_name,
       p.unit_cost,
       p.sale_price,
       ss.sku_code,
       ss.color
     FROM sale_lines sl
     LEFT JOIN stock_skus ss ON ss.id = sl.stock_sku_id
     LEFT JOIN products p ON p.id = COALESCE(ss.product_id, sl.product_id)
     WHERE sl.is_cancelled = 0
       AND sl.net_quantity > 0
       AND ${issueClause}
     ORDER BY sl.id ASC`,
  );

  return rows.map((row) => ({
    ...row,
    issues: computeAttentionIssues(row),
  }));
}

export async function assignSaleLineStockSku(
  lineId: number,
  stockSkuId: number,
  manualOverride = true,
  db: DbClient = dbClient,
): Promise<void> {
  const rows = await db.select<{
    stock_sku_id: number;
    product_id: number;
    unit_cost: number | null;
  }>(
    `SELECT
       ss.id AS stock_sku_id,
       ss.product_id,
       p.unit_cost
     FROM stock_skus ss
     JOIN products p ON p.id = ss.product_id
     WHERE ss.id = ?`,
    [stockSkuId],
  );
  if (rows.length === 0) {
    throw new Error(`Stock SKU ${stockSkuId} not found`);
  }

  const { product_id: productId, unit_cost: unitCost } = rows[0];
  const overrideFlag = manualOverride ? 1 : 0;

  await db.execute(
    `UPDATE sale_lines
     SET stock_sku_id = ?,
         product_id = ?,
         unit_cost_snapshot = ?,
         manual_override = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
    [stockSkuId, productId, unitCost, overrideFlag, lineId],
  );
}

export async function syncUnitCostSnapshotsForProduct(
  productId: number,
  db: DbClient = dbClient,
): Promise<number> {
  const products = await db.select<{ unit_cost: number | null }>(
    `SELECT unit_cost FROM products WHERE id = ?`,
    [productId],
  );
  if (products.length === 0 || products[0].unit_cost === null) {
    return 0;
  }

  const res = await db.execute(
    `UPDATE sale_lines
     SET unit_cost_snapshot = ?,
         updated_at = datetime('now')
     WHERE product_id = ?
       AND unit_cost_snapshot IS NULL`,
    [products[0].unit_cost, productId],
  );
  return res.rows_affected;
}

export async function listUnresolvedSaleLinesForReMatch(
  db: DbClient = dbClient,
): Promise<SaleLineRow[]> {
  return db.select<SaleLineRow>(
    `SELECT
       id, created_batch_id, last_batch_id, channel, order_id, line_key,
       external_line_id, order_date, order_status_raw, is_cancelled,
       seller_sku_raw, product_name_raw, variation_raw,
       quantity, returned_qty, net_quantity, product_id, stock_sku_id,
       unit_cost_snapshot, manual_override,
       net_revenue, platform_fees, currency, updated_at
     FROM sale_lines
     WHERE stock_sku_id IS NULL OR unit_cost_snapshot IS NULL
     ORDER BY id ASC`,
  );
}
