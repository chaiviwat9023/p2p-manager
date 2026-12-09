import {
  parseMarketplaceWorkbook,
  resolveSaleLines,
  type EngineSummary,
  type MarketplaceChannel,
  type ResolutionContext,
  type ResolvedSaleLine,
} from '../core';
import {
  dbClient,
  deleteImportBatch,
  listProducts,
  listSkuAliases,
  listStockSkus,
  type DbClient,
  type ImportBatchInput,
  type ImportBatchResult,
} from '../db';

export interface PreviewMarketplaceImportInput {
  channel: MarketplaceChannel;
  buffer: ArrayBuffer | Uint8Array;
  filename: string;
  periodLabel: string;
  affectsStock: boolean;
}

export interface ImportIssueCounts {
  unmatched_sku: number;
  missing_cost: number;
}

export interface ImportPreviewReport {
  channel: MarketplaceChannel;
  periodLabel: string;
  filename: string;
  affectsStock: boolean;
  totalRows: number;
  cancelledRows: number;
  activeRows: number;
  skippedEmptyRows: number;
  warnings: string[];
  resolvedLines: ResolvedSaleLine[];
  summary: EngineSummary;
  issueCounts: ImportIssueCounts;
}

/**
 * Loads catalog products, stock SKUs, and teachable SKU aliases
 * needed to run pure 2-layer strict `resolveSaleLines` matching.
 */
export async function buildResolutionContext(
  db: DbClient = dbClient,
): Promise<ResolutionContext> {
  const [products, stockSkus, skuAliases] = await Promise.all([
    listProducts(true, db),
    listStockSkus(undefined, db),
    listSkuAliases(db),
  ]);

  return {
    products,
    stockSkus,
    skuAliases,
  };
}

/**
 * Parses a Shopee or TikTok `.xlsx` export in memory and resolves lines against
 * the current standardized Stock SKUs and SKU Alias rules without writing to SQLite.
 */
export async function previewMarketplaceImport(
  input: PreviewMarketplaceImportInput,
  db: DbClient = dbClient,
): Promise<ImportPreviewReport> {
  const [preview, ctx] = await Promise.all([
    parseMarketplaceWorkbook(input.channel, input.buffer),
    buildResolutionContext(db),
  ]);

  const { resolved, summary } = resolveSaleLines(preview.lines, ctx);

  const issueCounts: ImportIssueCounts = {
    unmatched_sku: 0,
    missing_cost: 0,
  };

  for (const line of resolved) {
    for (const issue of line.issues) {
      issueCounts[issue] += 1;
    }
  }

  return {
    channel: input.channel,
    periodLabel: input.periodLabel,
    filename: input.filename,
    affectsStock: input.affectsStock,
    totalRows: preview.total_rows,
    cancelledRows: preview.cancelled_rows,
    activeRows: preview.active_rows,
    skippedEmptyRows: preview.skipped_empty_rows,
    warnings: preview.warnings,
    resolvedLines: resolved,
    summary,
    issueCounts,
  };
}

/**
 * Commits a previewed marketplace import atomically via `db.importBatchTx`.
 * Preserves existing `manual_override = 1` assignments on re-imported lines in Rust.
 */
export async function commitMarketplaceImport(
  previewReport: ImportPreviewReport,
  db: DbClient = dbClient,
): Promise<ImportBatchResult> {
  const batchInput: ImportBatchInput = {
    source_type: 'xlsx_upload',
    channel: previewReport.channel,
    period_label: previewReport.periodLabel,
    filename: previewReport.filename,
    affects_stock: previewReport.affectsStock ? 1 : 0,
    lines: previewReport.resolvedLines.map((line) => ({
      order_id: line.order_id,
      line_key: line.line_key,
      external_line_id: line.external_line_id,
      order_date: line.order_date,
      order_status_raw: line.order_status_raw,
      is_cancelled: line.is_cancelled ? 1 : 0,
      seller_sku_raw: line.seller_sku_raw,
      product_name_raw: line.product_name_raw,
      variation_raw: line.variation_raw,
      quantity: line.quantity,
      returned_qty: line.returned_qty,
      net_quantity: line.net_quantity,
      product_id: line.product_id,
      stock_sku_id: line.stock_sku_id,
      unit_cost_snapshot: line.unit_cost_snapshot,
      manual_override: 0,
      net_revenue: null,
      platform_fees: null,
      currency: 'THB',
    })),
  };

  return db.importBatchTx(batchInput);
}

/**
 * Deletes an Import Batch (rolling back any newly created Sale Lines via cascade).
 */
export async function rollbackImportBatch(
  batchId: number,
  db: DbClient = dbClient,
): Promise<void> {
  await deleteImportBatch(batchId, db);
}
