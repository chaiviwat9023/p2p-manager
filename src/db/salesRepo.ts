import type { AttentionIssueType } from '../core/types';
import { dbClient, type DbClient } from './client';
import type { AttentionLineRow, ImportBatchRow, SaleLineRow } from './types';

interface RawAttentionRow extends SaleLineRow {
  product_code: string | null;
  pattern: string | null;
  product_name: string | null;
  unit_cost: number | null;
  sale_price: number | null;
}

function computeAttentionIssues(row: RawAttentionRow): AttentionIssueType[] {
  if (row.is_cancelled !== 0 || row.net_quantity <= 0) {
    return [];
  }

  const issues: AttentionIssueType[] = [];
  if (row.product_id === null && row.parsed_code === null) {
    issues.push('no_product_code');
  } else if (row.product_id === null || row.unit_cost === null) {
    issues.push('missing_product_or_cost');
  }

  if (row.product_id !== null && row.stock_sku_id === null) {
    issues.push('unmatched_color');
  }

  return issues;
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
       seller_sku_raw, product_name_raw, variation_raw, parsed_code, parsed_pattern,
       quantity, returned_qty, net_quantity, product_id, stock_sku_id,
       unit_cost_snapshot, manual_product_override, manual_color_override,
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
  let issueClause = `(sl.product_id IS NULL OR p.unit_cost IS NULL OR sl.stock_sku_id IS NULL)`;
  if (filter === 'no_product_code') {
    issueClause = `(sl.product_id IS NULL AND sl.parsed_code IS NULL)`;
  } else if (filter === 'missing_product_or_cost') {
    issueClause = `((sl.product_id IS NULL AND sl.parsed_code IS NOT NULL) OR (sl.product_id IS NOT NULL AND p.unit_cost IS NULL))`;
  } else if (filter === 'unmatched_color') {
    issueClause = `(sl.product_id IS NOT NULL AND sl.stock_sku_id IS NULL)`;
  }

  const rows = await db.select<RawAttentionRow>(
    `SELECT
       sl.id, sl.created_batch_id, sl.last_batch_id, sl.channel, sl.order_id, sl.line_key,
       sl.external_line_id, sl.order_date, sl.order_status_raw, sl.is_cancelled,
       sl.seller_sku_raw, sl.product_name_raw, sl.variation_raw, sl.parsed_code, sl.parsed_pattern,
       sl.quantity, sl.returned_qty, sl.net_quantity, sl.product_id, sl.stock_sku_id,
       sl.unit_cost_snapshot, sl.manual_product_override, sl.manual_color_override,
       sl.net_revenue, sl.platform_fees, sl.currency, sl.updated_at,
       p.product_code,
       p.pattern,
       p.name AS product_name,
       p.unit_cost,
       p.sale_price
     FROM sale_lines sl
     LEFT JOIN products p ON p.id = sl.product_id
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

export async function assignSaleLineProduct(
  lineId: number,
  productId: number,
  manualOverride = true,
  db: DbClient = dbClient,
): Promise<void> {
  const products = await db.select<{ id: number; unit_cost: number | null }>(
    `SELECT id, unit_cost FROM products WHERE id = ?`,
    [productId],
  );
  if (products.length === 0) {
    throw new Error(`Product ${productId} not found`);
  }

  const unitCost = products[0].unit_cost;
  const overrideFlag = manualOverride ? 1 : 0;

  await db.execute(
    `UPDATE sale_lines
     SET product_id = ?,
         unit_cost_snapshot = ?,
         stock_sku_id = CASE
           WHEN stock_sku_id IS NOT NULL AND EXISTS (
             SELECT 1 FROM stock_skus WHERE id = sale_lines.stock_sku_id AND product_id = ?
           ) THEN stock_sku_id
           ELSE NULL
         END,
         manual_product_override = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
    [productId, unitCost, productId, overrideFlag, lineId],
  );
}

export async function assignSaleLineColor(
  lineId: number,
  stockSkuId: number,
  manualOverride = true,
  db: DbClient = dbClient,
): Promise<void> {
  const overrideFlag = manualOverride ? 1 : 0;
  await db.execute(
    `UPDATE sale_lines
     SET stock_sku_id = ?,
         manual_color_override = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
    [stockSkuId, overrideFlag, lineId],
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
       seller_sku_raw, product_name_raw, variation_raw, parsed_code, parsed_pattern,
       quantity, returned_qty, net_quantity, product_id, stock_sku_id,
       unit_cost_snapshot, manual_product_override, manual_color_override,
       net_revenue, platform_fees, currency, updated_at
     FROM sale_lines
     WHERE product_id IS NULL OR stock_sku_id IS NULL
     ORDER BY id ASC`,
  );
}
