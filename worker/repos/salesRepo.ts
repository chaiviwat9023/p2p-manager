import { z } from 'zod';
import {
  resolveSaleLines,
  type EngineSummary,
  type ResolutionContext,
} from '../../src/core/engine';
import {
  formatStandardSku,
  normalizeMatchKey,
  normalizePattern,
} from '../../src/core/normalization';
import {
  isMarketplaceChannel,
  type AttentionIssueType,
  type MarketplaceChannel,
  type ProductCatalogEntry,
  type RawSaleLine,
  type ResolvedSaleLine,
  type SkuAliasMatchType,
  type SkuAliasRule,
  type StockSkuEntry,
} from '../../src/core/types';
import {
  ApiError,
  VersionConflictError,
  isSqliteForeignKeyError,
  isSqliteUniqueError,
} from '../lib/errors';
import {
  normalizeAliasChannel,
  parseSkuAliasRow,
  upsertSkuAlias,
  type SkuAliasRow,
} from './aliasRepo';

export const MAX_IMPORT_LINES = 2500;

const ProductCatalogEntrySchema = z.object({
  id: z.number().int().positive(),
  product_code: z.string(),
  pattern: z.string(),
  name: z.string(),
  unit_cost: z.number().nullable(),
  sale_price: z.number().nullable(),
  status: z.enum(['active', 'inactive']),
});

const StockSkuEntrySchema = z.object({
  id: z.number().int().positive(),
  product_id: z.number().int().positive(),
  color: z.string(),
  sku_code: z.string(),
  status: z.enum(['active', 'inactive']),
});

const SkuAliasRuleSchema = z.object({
  id: z.number().int().positive(),
  channel: z.string().nullable(),
  match_type: z.enum(['seller_sku', 'product_name']),
  raw_value_norm: z.string(),
  stock_sku_id: z.number().int().positive(),
});

const ProductRowSchema = z.object({
  id: z.number().int().positive(),
  product_code: z.string(),
  pattern: z.string(),
  name: z.string(),
  unit_cost: z.number().nullable(),
  sale_price: z.number().nullable(),
  status: z.enum(['active', 'inactive']),
  note: z.string(),
  version: z.number().int().positive(),
  created_by: z.number().int().positive().nullable(),
  updated_by: z.number().int().positive().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const StockSkuRowSchema = z.object({
  id: z.number().int().positive(),
  product_id: z.number().int().positive(),
  color: z.string(),
  sku_code: z.string(),
  sku_code_norm: z.string(),
  is_custom_sku: z.number().int(),
  image_rel_path: z.string().nullable(),
  low_stock_threshold: z.number().int(),
  status: z.enum(['active', 'inactive']),
  note: z.string(),
  version: z.number().int().positive(),
  created_by: z.number().int().positive().nullable(),
  updated_by: z.number().int().positive().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const ImportBatchRowSchema = z.object({
  id: z.number().int().positive(),
  batch_key: z.string(),
  source_type: z.enum(['xlsx_upload', 'api_sync']),
  channel: z.string(),
  period_label: z.string(),
  filename: z.string().nullable(),
  affects_stock: z.number().int(),
  row_count: z.number().int(),
  created_by: z.number().int().positive().nullable(),
  created_by_name: z.string().nullable().optional(),
  imported_at: z.string(),
});

const SaleLineRowSchema = z.object({
  id: z.number().int().positive(),
  created_batch_id: z.number().int().positive(),
  last_batch_id: z.number().int().positive(),
  channel: z.string(),
  order_id: z.string(),
  line_key: z.string(),
  external_line_id: z.string().nullable(),
  order_date: z.string().nullable(),
  order_status_raw: z.string(),
  is_cancelled: z.number().int(),
  seller_sku_raw: z.string().nullable(),
  product_name_raw: z.string(),
  variation_raw: z.string().nullable(),
  quantity: z.number().int(),
  returned_qty: z.number().int(),
  net_quantity: z.number().int(),
  product_id: z.number().int().positive().nullable(),
  stock_sku_id: z.number().int().positive().nullable(),
  unit_cost_snapshot: z.number().nullable(),
  manual_override: z.number().int(),
  version: z.number().int().positive(),
  resolved_by: z.number().int().positive().nullable(),
  resolved_by_name: z.string().nullable().optional(),
  net_revenue: z.number().nullable(),
  platform_fees: z.number().nullable(),
  currency: z.string(),
  updated_at: z.string(),
});

const RawAttentionRowSchema = SaleLineRowSchema.extend({
  product_code: z.string().nullable(),
  pattern: z.string().nullable(),
  product_name: z.string().nullable(),
  unit_cost: z.number().nullable(),
  sale_price: z.number().nullable(),
  sku_code: z.string().nullable(),
  color: z.string().nullable(),
});

const InsertBatchReturningSchema = z.object({
  id: z.number().int().positive(),
});

const UpsertSaleLineReturningSchema = z.object({
  was_inserted: z.number().int(),
  is_cancelled: z.number().int(),
  net_quantity: z.number().int(),
  stock_sku_id: z.number().int().positive().nullable(),
  unit_cost_snapshot: z.number().nullable(),
});

const StockSkuTargetSchema = z.object({
  stock_sku_id: z.number().int().positive(),
  product_id: z.number().int().positive(),
  unit_cost: z.number().nullable(),
});

export type ProductRow = z.infer<typeof ProductRowSchema>;
export type StockSkuRow = z.infer<typeof StockSkuRowSchema>;
export type ImportBatchRow = z.infer<typeof ImportBatchRowSchema>;
export type SaleLineRow = z.infer<typeof SaleLineRowSchema>;
type RawAttentionRow = z.infer<typeof RawAttentionRowSchema>;

export interface AttentionLineRow extends RawAttentionRow {
  issues: AttentionIssueType[];
}

export interface ImportIssueCounts {
  unmatched_sku: number;
  missing_cost: number;
}

export interface ImportPreviewReport {
  channel: MarketplaceChannel;
  periodLabel: string;
  filename: string | null;
  affectsStock: boolean;
  totalRows: number;
  cancelledRows: number;
  activeRows: number;
  resolvedLines: ResolvedSaleLine[];
  summary: EngineSummary;
  issueCounts: ImportIssueCounts;
}

export interface CommitImportInput {
  channel: MarketplaceChannel;
  periodLabel: string;
  filename: string | null;
  affectsStock: boolean;
  sourceType?: 'xlsx_upload' | 'api_sync';
  lines: RawSaleLine[];
  userId: number;
}

export interface CommitImportResult {
  batchId: number;
  insertedCount: number;
  updatedCount: number;
  unresolvedCount: number;
}

export interface ReResolveResult {
  scannedCount: number;
  skuUpdatedCount: number;
  costSyncedCount: number;
}

export interface ResolveSaleLineInput {
  saleLineId: number;
  stockSkuId: number;
  version: number;
  userId: number;
  saveSkuAlias?: boolean;
  aliasMatchType?: SkuAliasMatchType;
  channelScope?: string | null;
  sellerSkuRaw?: string | null;
  productNameRaw?: string | null;
}

export interface ResolveSaleLineResult {
  line: SaleLineRow;
  savedAlias: SkuAliasRow | null;
  rematch: ReResolveResult;
}

export interface QuickAddProductSkuInput {
  saleLineId: number;
  productCode: string;
  pattern?: string;
  name?: string;
  color: string;
  unitCost: number | null;
  salePrice?: number | null;
  skuCode?: string;
  isCustomSku?: boolean;
  lowStockThreshold?: number;
  version?: number;
  userId: number;
  saveSkuAlias?: boolean;
  aliasMatchType?: SkuAliasMatchType;
  channelScope?: string | null;
  sellerSkuRaw?: string | null;
  productNameRaw?: string | null;
}

export interface QuickAddProductSkuResult {
  product: ProductRow;
  stockSku: StockSkuRow;
  createdProduct: boolean;
  createdStockSku: boolean;
  savedAlias: SkuAliasRow | null;
  costSyncedCount: number;
  rematch: ReResolveResult;
}

function parseRows<T>(rows: unknown[], schema: z.ZodType<T>): T[] {
  const parsed: T[] = [];
  for (const row of rows) {
    const res = schema.safeParse(row);
    if (res.success) {
      parsed.push(res.data);
    }
  }
  return parsed;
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

function toRawSaleLine(row: SaleLineRow): RawSaleLine | null {
  if (!isMarketplaceChannel(row.channel)) {
    return null;
  }
  return {
    channel: row.channel,
    order_id: row.order_id,
    line_key: row.line_key,
    external_line_id: row.external_line_id,
    order_date: row.order_date,
    order_status_raw: row.order_status_raw,
    seller_sku_raw: row.seller_sku_raw,
    product_name_raw: row.product_name_raw,
    variation_raw: row.variation_raw,
    quantity: row.quantity,
    returned_qty: row.returned_qty,
  };
}

function resolveAliasSpec(
  saleLine: Pick<SaleLineRow, 'seller_sku_raw' | 'product_name_raw'>,
  options: {
    saveSkuAlias?: boolean;
    aliasMatchType?: SkuAliasMatchType;
    channelScope?: string | null;
    sellerSkuRaw?: string | null;
    productNameRaw?: string | null;
  },
): { channel: string | null; matchType: SkuAliasMatchType; rawValueNorm: string } | null {
  if (!options.saveSkuAlias) {
    return null;
  }
  const effectiveSellerSku = options.sellerSkuRaw ?? saleLine.seller_sku_raw;
  const effectiveProductName = options.productNameRaw ?? saleLine.product_name_raw;
  const hasSellerSku = normalizeMatchKey(effectiveSellerSku).length > 0;
  const matchType: SkuAliasMatchType =
    options.aliasMatchType ?? (hasSellerSku ? 'seller_sku' : 'product_name');
  const rawValue = matchType === 'seller_sku' ? effectiveSellerSku : effectiveProductName;
  const rawValueNorm = normalizeMatchKey(rawValue);
  if (rawValueNorm.length === 0) {
    return null;
  }
  return {
    channel: normalizeAliasChannel(options.channelScope),
    matchType,
    rawValueNorm,
  };
}

export async function loadResolutionContext(
  db: D1Database,
): Promise<ResolutionContext> {
  const [productsRes, stockSkusRes, aliasesRes] = await db.batch([
    db.prepare(
      `SELECT id, product_code, pattern, name, unit_cost, sale_price, status
       FROM products
       ORDER BY id ASC`,
    ),
    db.prepare(
      `SELECT id, product_id, color, sku_code, status
       FROM stock_skus
       ORDER BY id ASC`,
    ),
    db.prepare(
      `SELECT id, channel, match_type, raw_value_norm, stock_sku_id
       FROM sku_aliases
       ORDER BY id ASC`,
    ),
  ]);

  const products: ProductCatalogEntry[] = parseRows(
    productsRes?.results ?? [],
    ProductCatalogEntrySchema,
  );
  const stockSkus: StockSkuEntry[] = parseRows(
    stockSkusRes?.results ?? [],
    StockSkuEntrySchema,
  );
  const skuAliases: SkuAliasRule[] = parseRows(
    aliasesRes?.results ?? [],
    SkuAliasRuleSchema,
  );

  return { products, stockSkus, skuAliases };
}

export async function previewImport(
  db: D1Database,
  input: {
    channel: MarketplaceChannel;
    periodLabel: string;
    filename: string | null;
    affectsStock: boolean;
    lines: RawSaleLine[];
  },
): Promise<ImportPreviewReport> {
  const ctx = await loadResolutionContext(db);
  const { resolved, summary } = resolveSaleLines(input.lines, ctx);

  const issueCounts: ImportIssueCounts = {
    unmatched_sku: 0,
    missing_cost: 0,
  };
  let cancelledRows = 0;
  let activeRows = 0;

  for (const line of resolved) {
    if (line.is_cancelled) {
      cancelledRows += 1;
    } else {
      activeRows += 1;
    }
    for (const issue of line.issues) {
      issueCounts[issue] += 1;
    }
  }

  return {
    channel: input.channel,
    periodLabel: input.periodLabel,
    filename: input.filename,
    affectsStock: input.affectsStock,
    totalRows: resolved.length,
    cancelledRows,
    activeRows,
    resolvedLines: resolved,
    summary,
    issueCounts,
  };
}

/**
 * Loads live catalog/aliases, resolves `RawSaleLine[]`, and commits the `import_batches` row
 * plus all `sale_lines` upserts in ONE atomic `env.DB.batch([...])`.
 */
export async function commitImport(
  db: D1Database,
  input: CommitImportInput,
): Promise<CommitImportResult> {
  const ctx = await loadResolutionContext(db);
  const { resolved } = resolveSaleLines(input.lines, ctx);
  const batchKey = crypto.randomUUID();

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO import_batches (
           batch_key,
           source_type,
           channel,
           period_label,
           filename,
           affects_stock,
           row_count,
           created_by
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING id`,
      )
      .bind(
        batchKey,
        input.sourceType ?? 'xlsx_upload',
        input.channel,
        input.periodLabel,
        input.filename,
        input.affectsStock ? 1 : 0,
        resolved.length,
        input.userId,
      ),
  ];

  const upsertSql = `INSERT INTO sale_lines (
      created_batch_id,
      last_batch_id,
      channel,
      order_id,
      line_key,
      external_line_id,
      order_date,
      order_status_raw,
      is_cancelled,
      seller_sku_raw,
      product_name_raw,
      variation_raw,
      quantity,
      returned_qty,
      net_quantity,
      product_id,
      stock_sku_id,
      unit_cost_snapshot,
      manual_override,
      net_revenue,
      platform_fees,
      currency
    )
    VALUES (
      (SELECT id FROM import_batches WHERE batch_key = ?),
      (SELECT id FROM import_batches WHERE batch_key = ?),
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, 'THB'
    )
    ON CONFLICT(channel, order_id, line_key) DO UPDATE SET
      last_batch_id = excluded.last_batch_id,
      external_line_id = COALESCE(excluded.external_line_id, sale_lines.external_line_id),
      order_date = excluded.order_date,
      order_status_raw = excluded.order_status_raw,
      is_cancelled = excluded.is_cancelled,
      seller_sku_raw = excluded.seller_sku_raw,
      product_name_raw = excluded.product_name_raw,
      variation_raw = excluded.variation_raw,
      quantity = excluded.quantity,
      returned_qty = excluded.returned_qty,
      net_quantity = excluded.net_quantity,
      product_id = CASE
        WHEN sale_lines.manual_override = 1 THEN sale_lines.product_id
        ELSE excluded.product_id
      END,
      stock_sku_id = CASE
        WHEN sale_lines.manual_override = 1 THEN sale_lines.stock_sku_id
        ELSE excluded.stock_sku_id
      END,
      unit_cost_snapshot = CASE
        WHEN sale_lines.manual_override = 1 THEN sale_lines.unit_cost_snapshot
        ELSE excluded.unit_cost_snapshot
      END,
      manual_override = sale_lines.manual_override,
      version = sale_lines.version + 1,
      net_revenue = COALESCE(excluded.net_revenue, sale_lines.net_revenue),
      platform_fees = COALESCE(excluded.platform_fees, sale_lines.platform_fees),
      currency = excluded.currency,
      updated_at = datetime('now')
    RETURNING
      (created_batch_id = (SELECT id FROM import_batches WHERE batch_key = ?)) AS was_inserted,
      is_cancelled,
      net_quantity,
      stock_sku_id,
      unit_cost_snapshot`;

  for (const line of resolved) {
    statements.push(
      db
        .prepare(upsertSql)
        .bind(
          batchKey,
          batchKey,
          input.channel,
          line.order_id,
          line.line_key,
          line.external_line_id,
          line.order_date,
          line.order_status_raw,
          line.is_cancelled ? 1 : 0,
          line.seller_sku_raw,
          line.product_name_raw,
          line.variation_raw,
          line.quantity,
          line.returned_qty,
          line.net_quantity,
          line.product_id,
          line.stock_sku_id,
          line.unit_cost_snapshot,
          batchKey,
        ),
    );
  }

  let results: D1Result[];
  try {
    results = await db.batch(statements);
  } catch (err) {
    if (isSqliteForeignKeyError(err)) {
      throw new ApiError({
        status: 400,
        code: 'BAD_REQUEST',
        message: 'Import references an unknown channel or catalog record.',
      });
    }
    throw err;
  }

  const batchHeader = InsertBatchReturningSchema.safeParse(results[0]?.results[0]);
  if (!batchHeader.success) {
    throw new ApiError({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Failed to retrieve created import batch ID.',
    });
  }

  let insertedCount = 0;
  let updatedCount = 0;
  let unresolvedCount = 0;

  for (let i = 1; i < results.length; i++) {
    const row = UpsertSaleLineReturningSchema.safeParse(results[i]?.results[0]);
    if (!row.success) {
      continue;
    }
    if (row.data.was_inserted === 1) {
      insertedCount += 1;
    } else {
      updatedCount += 1;
    }
    if (
      row.data.is_cancelled === 0 &&
      row.data.net_quantity > 0 &&
      (row.data.stock_sku_id === null || row.data.unit_cost_snapshot === null)
    ) {
      unresolvedCount += 1;
    }
  }

  return {
    batchId: batchHeader.data.id,
    insertedCount,
    updatedCount,
    unresolvedCount,
  };
}

export async function listImportBatches(db: D1Database): Promise<ImportBatchRow[]> {
  const { results } = await db
    .prepare(
      `SELECT
         ib.id,
         ib.batch_key,
         ib.source_type,
         ib.channel,
         ib.period_label,
         ib.filename,
         ib.affects_stock,
         ib.row_count,
         ib.created_by,
         u.display_name AS created_by_name,
         ib.imported_at
       FROM import_batches ib
       LEFT JOIN users u ON u.id = ib.created_by
       ORDER BY ib.imported_at DESC, ib.id DESC`,
    )
    .all();

  return parseRows(results, ImportBatchRowSchema);
}

export async function getImportBatchById(
  db: D1Database,
  batchId: number,
): Promise<ImportBatchRow | null> {
  const row = await db
    .prepare(
      `SELECT
         ib.id,
         ib.batch_key,
         ib.source_type,
         ib.channel,
         ib.period_label,
         ib.filename,
         ib.affects_stock,
         ib.row_count,
         ib.created_by,
         u.display_name AS created_by_name,
         ib.imported_at
       FROM import_batches ib
       LEFT JOIN users u ON u.id = ib.created_by
       WHERE ib.id = ?`,
    )
    .bind(batchId)
    .first();

  const parsed = ImportBatchRowSchema.safeParse(row);
  return parsed.success ? parsed.data : null;
}

export async function listSaleLinesByBatch(
  db: D1Database,
  batchId: number,
): Promise<SaleLineRow[]> {
  const { results } = await db
    .prepare(
      `SELECT
         sl.id, sl.created_batch_id, sl.last_batch_id, sl.channel, sl.order_id, sl.line_key,
         sl.external_line_id, sl.order_date, sl.order_status_raw, sl.is_cancelled,
         sl.seller_sku_raw, sl.product_name_raw, sl.variation_raw,
         sl.quantity, sl.returned_qty, sl.net_quantity, sl.product_id, sl.stock_sku_id,
         sl.unit_cost_snapshot, sl.manual_override, sl.version, sl.resolved_by,
         u.display_name AS resolved_by_name,
         sl.net_revenue, sl.platform_fees, sl.currency, sl.updated_at
       FROM sale_lines sl
       LEFT JOIN users u ON u.id = sl.resolved_by
       WHERE sl.last_batch_id = ? OR sl.created_batch_id = ?
       ORDER BY sl.id ASC`,
    )
    .bind(batchId, batchId)
    .all();

  return parseRows(results, SaleLineRowSchema);
}

export async function updateImportBatchAffectsStock(
  db: D1Database,
  batchId: number,
  affectsStock: boolean,
): Promise<ImportBatchRow | null> {
  const updated = await db
    .prepare(
      `UPDATE import_batches
       SET affects_stock = ?
       WHERE id = ?
       RETURNING id`,
    )
    .bind(affectsStock ? 1 : 0, batchId)
    .first();

  if (!updated) {
    return null;
  }
  return getImportBatchById(db, batchId);
}

/**
 * Detaches surviving lines created by earlier batches and deletes the batch atomically in `env.DB.batch()`.
 */
export async function deleteImportBatch(
  db: D1Database,
  batchId: number,
): Promise<boolean> {
  const [, deleteResult] = await db.batch([
    db
      .prepare(
        `UPDATE sale_lines
         SET last_batch_id = created_batch_id
         WHERE last_batch_id = ? AND created_batch_id != ?`,
      )
      .bind(batchId, batchId),
    db.prepare(`DELETE FROM import_batches WHERE id = ?`).bind(batchId),
  ]);

  return (deleteResult?.meta.changes ?? 0) > 0;
}

export async function getSaleLineById(
  db: D1Database,
  saleLineId: number,
): Promise<SaleLineRow | null> {
  const row = await db
    .prepare(
      `SELECT
         sl.id, sl.created_batch_id, sl.last_batch_id, sl.channel, sl.order_id, sl.line_key,
         sl.external_line_id, sl.order_date, sl.order_status_raw, sl.is_cancelled,
         sl.seller_sku_raw, sl.product_name_raw, sl.variation_raw,
         sl.quantity, sl.returned_qty, sl.net_quantity, sl.product_id, sl.stock_sku_id,
         sl.unit_cost_snapshot, sl.manual_override, sl.version, sl.resolved_by,
         u.display_name AS resolved_by_name,
         sl.net_revenue, sl.platform_fees, sl.currency, sl.updated_at
       FROM sale_lines sl
       LEFT JOIN users u ON u.id = sl.resolved_by
       WHERE sl.id = ?`,
    )
    .bind(saleLineId)
    .first();

  const parsed = SaleLineRowSchema.safeParse(row);
  return parsed.success ? parsed.data : null;
}

export async function listNeedsAttentionLines(
  db: D1Database,
  filter?: AttentionIssueType,
): Promise<AttentionLineRow[]> {
  let issueClause = `(sl.stock_sku_id IS NULL OR p.unit_cost IS NULL)`;
  if (filter === 'unmatched_sku') {
    issueClause = `(sl.stock_sku_id IS NULL)`;
  } else if (filter === 'missing_cost') {
    issueClause = `(sl.stock_sku_id IS NOT NULL AND p.unit_cost IS NULL)`;
  }

  const { results } = await db
    .prepare(
      `SELECT
         sl.id, sl.created_batch_id, sl.last_batch_id, sl.channel, sl.order_id, sl.line_key,
         sl.external_line_id, sl.order_date, sl.order_status_raw, sl.is_cancelled,
         sl.seller_sku_raw, sl.product_name_raw, sl.variation_raw,
         sl.quantity, sl.returned_qty, sl.net_quantity, sl.product_id, sl.stock_sku_id,
         sl.unit_cost_snapshot, sl.manual_override, sl.version, sl.resolved_by,
         u.display_name AS resolved_by_name,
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
       LEFT JOIN users u ON u.id = sl.resolved_by
       WHERE sl.is_cancelled = 0
         AND sl.net_quantity > 0
         AND ${issueClause}
       ORDER BY sl.id ASC`,
    )
    .all();

  const rows = parseRows(results, RawAttentionRowSchema);
  return rows.map((row) => ({
    ...row,
    issues: computeAttentionIssues(row),
  }));
}

/**
 * Re-runs strict 2-layer matching across all unresolved `sale_lines` and applies updates
 * (`WHERE manual_override = 0 AND stock_sku_id IS NULL`) plus missing cost backfills in ONE `env.DB.batch()`.
 */
export async function reResolveAllUnresolvedLines(
  db: D1Database,
): Promise<ReResolveResult> {
  const [unresolvedRes, productsRes, stockSkusRes, aliasesRes] = await db.batch([
    db.prepare(
      `SELECT
         sl.id, sl.created_batch_id, sl.last_batch_id, sl.channel, sl.order_id, sl.line_key,
         sl.external_line_id, sl.order_date, sl.order_status_raw, sl.is_cancelled,
         sl.seller_sku_raw, sl.product_name_raw, sl.variation_raw,
         sl.quantity, sl.returned_qty, sl.net_quantity, sl.product_id, sl.stock_sku_id,
         sl.unit_cost_snapshot, sl.manual_override, sl.version, sl.resolved_by,
         sl.net_revenue, sl.platform_fees, sl.currency, sl.updated_at
       FROM sale_lines sl
       WHERE sl.stock_sku_id IS NULL OR sl.unit_cost_snapshot IS NULL
       ORDER BY sl.id ASC`,
    ),
    db.prepare(
      `SELECT id, product_code, pattern, name, unit_cost, sale_price, status
       FROM products
       ORDER BY id ASC`,
    ),
    db.prepare(
      `SELECT id, product_id, color, sku_code, status
       FROM stock_skus
       ORDER BY id ASC`,
    ),
    db.prepare(
      `SELECT id, channel, match_type, raw_value_norm, stock_sku_id
       FROM sku_aliases
       ORDER BY id ASC`,
    ),
  ]);

  const unresolvedLines = parseRows(unresolvedRes?.results ?? [], SaleLineRowSchema);
  if (unresolvedLines.length === 0) {
    return { scannedCount: 0, skuUpdatedCount: 0, costSyncedCount: 0 };
  }

  const ctx: ResolutionContext = {
    products: parseRows(productsRes?.results ?? [], ProductCatalogEntrySchema),
    stockSkus: parseRows(stockSkusRes?.results ?? [], StockSkuEntrySchema),
    skuAliases: parseRows(aliasesRes?.results ?? [], SkuAliasRuleSchema),
  };

  const productById = new Map(ctx.products.map((p) => [p.id, p]));
  const marketplaceLines: SaleLineRow[] = [];
  const rawLines: RawSaleLine[] = [];
  const productsNeedingCostSync = new Set<number>();

  for (const line of unresolvedLines) {
    const raw = toRawSaleLine(line);
    if (raw) {
      marketplaceLines.push(line);
      rawLines.push(raw);
    } else if (
      line.product_id !== null &&
      line.unit_cost_snapshot === null &&
      productById.get(line.product_id)?.unit_cost != null
    ) {
      productsNeedingCostSync.add(line.product_id);
    }
  }

  const { resolved } =
    rawLines.length > 0 ? resolveSaleLines(rawLines, ctx) : { resolved: [] };

  const skuUpdateStmts: D1PreparedStatement[] = [];
  const costSyncStmts: D1PreparedStatement[] = [];

  for (let i = 0; i < marketplaceLines.length; i++) {
    const line = marketplaceLines[i];
    const matched = resolved[i];
    if (!line || !matched) {
      continue;
    }

    if (
      line.manual_override === 0 &&
      line.stock_sku_id === null &&
      matched.stock_sku_id !== null &&
      matched.product_id !== null
    ) {
      skuUpdateStmts.push(
        db
          .prepare(
            `UPDATE sale_lines
             SET stock_sku_id = ?,
                 product_id = ?,
                 unit_cost_snapshot = ?,
                 version = version + 1,
                 updated_at = datetime('now')
             WHERE id = ?
               AND manual_override = 0
               AND stock_sku_id IS NULL`,
          )
          .bind(
            matched.stock_sku_id,
            matched.product_id,
            matched.unit_cost_snapshot,
            line.id,
          ),
      );
    } else if (
      line.product_id !== null &&
      line.unit_cost_snapshot === null &&
      productById.get(line.product_id)?.unit_cost != null
    ) {
      productsNeedingCostSync.add(line.product_id);
    }
  }

  for (const productId of productsNeedingCostSync) {
    const unitCost = productById.get(productId)?.unit_cost ?? null;
    if (unitCost !== null) {
      costSyncStmts.push(
        db
          .prepare(
            `UPDATE sale_lines
             SET unit_cost_snapshot = ?,
                 updated_at = datetime('now')
             WHERE product_id = ?
               AND unit_cost_snapshot IS NULL`,
          )
          .bind(unitCost, productId),
      );
    }
  }

  const allStatements = [...skuUpdateStmts, ...costSyncStmts];
  if (allStatements.length === 0) {
    return {
      scannedCount: unresolvedLines.length,
      skuUpdatedCount: 0,
      costSyncedCount: 0,
    };
  }

  const batchResults = await db.batch(allStatements);

  let skuUpdatedCount = 0;
  for (let i = 0; i < skuUpdateStmts.length; i++) {
    skuUpdatedCount += batchResults[i]?.meta.changes ?? 0;
  }

  let costSyncedCount = 0;
  for (let i = skuUpdateStmts.length; i < batchResults.length; i++) {
    costSyncedCount += batchResults[i]?.meta.changes ?? 0;
  }

  return {
    scannedCount: unresolvedLines.length,
    skuUpdatedCount,
    costSyncedCount,
  };
}

/**
 * Resolves a single `sale_line` to a `Stock SKU` with `version` optimistic locking,
 * optionally saves a teachable `SKU Alias`, and re-resolves remaining unresolved lines.
 */
export async function resolveSaleLine(
  db: D1Database,
  input: ResolveSaleLineInput,
): Promise<ResolveSaleLineResult> {
  const [skuRes, lineRes] = await db.batch([
    db
      .prepare(
        `SELECT ss.id AS stock_sku_id, ss.product_id, p.unit_cost
         FROM stock_skus ss
         JOIN products p ON p.id = ss.product_id
         WHERE ss.id = ?`,
      )
      .bind(input.stockSkuId),
    db
      .prepare(
        `SELECT
           sl.id, sl.created_batch_id, sl.last_batch_id, sl.channel, sl.order_id, sl.line_key,
           sl.external_line_id, sl.order_date, sl.order_status_raw, sl.is_cancelled,
           sl.seller_sku_raw, sl.product_name_raw, sl.variation_raw,
           sl.quantity, sl.returned_qty, sl.net_quantity, sl.product_id, sl.stock_sku_id,
           sl.unit_cost_snapshot, sl.manual_override, sl.version, sl.resolved_by,
           u.display_name AS resolved_by_name,
           sl.net_revenue, sl.platform_fees, sl.currency, sl.updated_at
         FROM sale_lines sl
         LEFT JOIN users u ON u.id = sl.resolved_by
         WHERE sl.id = ?`,
      )
      .bind(input.saleLineId),
  ]);

  const skuParsed = StockSkuTargetSchema.safeParse(skuRes?.results[0]);
  if (!skuParsed.success) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Stock SKU ${input.stockSkuId} not found.`,
    });
  }

  const lineParsed = SaleLineRowSchema.safeParse(lineRes?.results[0]);
  if (!lineParsed.success) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Sale line ${input.saleLineId} not found.`,
    });
  }

  const existingLine = lineParsed.data;
  if (existingLine.version !== input.version) {
    throw new VersionConflictError({
      latest: existingLine,
      updatedByName: existingLine.resolved_by_name ?? null,
    });
  }

  const updateRes = await db
    .prepare(
      `UPDATE sale_lines
       SET stock_sku_id = ?,
           product_id = ?,
           unit_cost_snapshot = ?,
           manual_override = 1,
           version = version + 1,
           resolved_by = ?,
           updated_at = datetime('now')
       WHERE id = ? AND version = ?`,
    )
    .bind(
      skuParsed.data.stock_sku_id,
      skuParsed.data.product_id,
      skuParsed.data.unit_cost,
      input.userId,
      input.saleLineId,
      input.version,
    )
    .run();

  if ((updateRes.meta.changes ?? 0) === 0) {
    const latest = await getSaleLineById(db, input.saleLineId);
    if (!latest) {
      throw new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: `Sale line ${input.saleLineId} not found.`,
      });
    }
    throw new VersionConflictError({
      latest,
      updatedByName: latest.resolved_by_name ?? null,
    });
  }

  let savedAlias: SkuAliasRow | null = null;
  const aliasSpec = resolveAliasSpec(existingLine, {
    saveSkuAlias: input.saveSkuAlias,
    aliasMatchType: input.aliasMatchType,
    channelScope: input.channelScope,
    sellerSkuRaw: input.sellerSkuRaw,
    productNameRaw: input.productNameRaw,
  });

  if (aliasSpec) {
    savedAlias = await upsertSkuAlias(db, {
      channel: aliasSpec.channel,
      matchType: aliasSpec.matchType,
      rawValue: aliasSpec.rawValueNorm,
      stockSkuId: skuParsed.data.stock_sku_id,
      createdBy: input.userId,
    });
  }

  const rematch = await reResolveAllUnresolvedLines(db);
  const updatedLine = await getSaleLineById(db, input.saleLineId);
  if (!updatedLine) {
    throw new ApiError({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Failed to reload resolved sale line.',
    });
  }

  return {
    line: updatedLine,
    savedAlias,
    rematch,
  };
}

/**
 * Executes `quickAddProductSkuAndResolve` (create/upsert Product + Stock SKU + resolve line
 * + optional SKU Alias + cost backfill + re-match of other unresolved lines) in ONE atomic `env.DB.batch()`.
 */
export async function quickAddProductSkuAndResolve(
  db: D1Database,
  input: QuickAddProductSkuInput,
): Promise<QuickAddProductSkuResult> {
  const productCode = input.productCode.normalize('NFC').trim();
  if (!productCode) {
    throw new ApiError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'product_code must not be empty.',
    });
  }
  const color = input.color.normalize('NFC').trim();
  if (!color) {
    throw new ApiError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'color must not be empty.',
    });
  }
  const pattern = normalizePattern(input.pattern);

  const isCustomSku = Boolean(input.isCustomSku && input.skuCode?.trim());
  const skuCode = isCustomSku
    ? input.skuCode!.normalize('NFC').trim()
    : formatStandardSku(productCode, pattern, color);
  const skuCodeNorm = normalizeMatchKey(skuCode);
  if (!skuCodeNorm) {
    throw new ApiError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Unable to derive a valid normalized SKU code.',
    });
  }

  // Single read batch to inspect current state and pre-compute re-match targets.
  const [
    lineRes,
    existingProductRes,
    existingSkuRes,
    unresolvedRes,
    allProductsRes,
    allSkusRes,
    allAliasesRes,
  ] = await db.batch([
    db
      .prepare(
        `SELECT
           sl.id, sl.created_batch_id, sl.last_batch_id, sl.channel, sl.order_id, sl.line_key,
           sl.external_line_id, sl.order_date, sl.order_status_raw, sl.is_cancelled,
           sl.seller_sku_raw, sl.product_name_raw, sl.variation_raw,
           sl.quantity, sl.returned_qty, sl.net_quantity, sl.product_id, sl.stock_sku_id,
           sl.unit_cost_snapshot, sl.manual_override, sl.version, sl.resolved_by,
           u.display_name AS resolved_by_name,
           sl.net_revenue, sl.platform_fees, sl.currency, sl.updated_at
         FROM sale_lines sl
         LEFT JOIN users u ON u.id = sl.resolved_by
         WHERE sl.id = ?`,
      )
      .bind(input.saleLineId),
    db
      .prepare(
        `SELECT id, product_code, pattern, name, unit_cost, sale_price, status, note,
                version, created_by, updated_by, created_at, updated_at
         FROM products
         WHERE product_code = ? AND pattern = ?`,
      )
      .bind(productCode, pattern),
    db
      .prepare(
        `SELECT ss.id, ss.product_id, ss.color, ss.sku_code, ss.sku_code_norm,
                ss.is_custom_sku, ss.image_rel_path, ss.low_stock_threshold, ss.status,
                ss.note, ss.version, ss.created_by, ss.updated_by, ss.created_at, ss.updated_at
         FROM stock_skus ss
         JOIN products p ON p.id = ss.product_id
         WHERE p.product_code = ? AND p.pattern = ? AND ss.color = ?`,
      )
      .bind(productCode, pattern, color),
    db.prepare(
      `SELECT
         sl.id, sl.created_batch_id, sl.last_batch_id, sl.channel, sl.order_id, sl.line_key,
         sl.external_line_id, sl.order_date, sl.order_status_raw, sl.is_cancelled,
         sl.seller_sku_raw, sl.product_name_raw, sl.variation_raw,
         sl.quantity, sl.returned_qty, sl.net_quantity, sl.product_id, sl.stock_sku_id,
         sl.unit_cost_snapshot, sl.manual_override, sl.version, sl.resolved_by,
         sl.net_revenue, sl.platform_fees, sl.currency, sl.updated_at
       FROM sale_lines sl
       WHERE sl.stock_sku_id IS NULL OR sl.unit_cost_snapshot IS NULL
       ORDER BY sl.id ASC`,
    ),
    db.prepare(
      `SELECT id, product_code, pattern, name, unit_cost, sale_price, status
       FROM products
       ORDER BY id ASC`,
    ),
    db.prepare(
      `SELECT id, product_id, color, sku_code, status
       FROM stock_skus
       ORDER BY id ASC`,
    ),
    db.prepare(
      `SELECT id, channel, match_type, raw_value_norm, stock_sku_id
       FROM sku_aliases
       ORDER BY id ASC`,
    ),
  ]);

  const targetLineParsed = SaleLineRowSchema.safeParse(lineRes?.results[0]);
  if (!targetLineParsed.success) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Sale line ${input.saleLineId} not found.`,
    });
  }
  const targetLine = targetLineParsed.data;

  if (input.version !== undefined && targetLine.version !== input.version) {
    throw new VersionConflictError({
      latest: targetLine,
      updatedByName: targetLine.resolved_by_name ?? null,
    });
  }

  const existingProductParsed = ProductRowSchema.safeParse(existingProductRes?.results[0]);
  const existingProduct = existingProductParsed.success ? existingProductParsed.data : null;

  const existingSkuParsed = StockSkuRowSchema.safeParse(existingSkuRes?.results[0]);
  const existingSku = existingSkuParsed.success ? existingSkuParsed.data : null;

  const aliasSpec = resolveAliasSpec(targetLine, {
    saveSkuAlias: input.saveSkuAlias,
    aliasMatchType: input.aliasMatchType,
    channelScope: input.channelScope,
    sellerSkuRaw: input.sellerSkuRaw,
    productNameRaw: input.productNameRaw,
  });

  // Simulate post-quick-add ResolutionContext in memory so all re-match updates run inside the same D1.batch().
  const SYNTHETIC_PRODUCT_ID = -1;
  const SYNTHETIC_SKU_ID = -2;
  const effectiveProductId = existingProduct ? existingProduct.id : SYNTHETIC_PRODUCT_ID;
  const effectiveSkuId = existingSku ? existingSku.id : SYNTHETIC_SKU_ID;
  const effectiveSkuCode = existingSku ? existingSku.sku_code : skuCode;

  const simProducts: ProductCatalogEntry[] = parseRows(
    allProductsRes?.results ?? [],
    ProductCatalogEntrySchema,
  ).filter((p) => p.id !== effectiveProductId);
  simProducts.push({
    id: effectiveProductId,
    product_code: productCode,
    pattern,
    name: input.name ?? existingProduct?.name ?? '',
    unit_cost: input.unitCost,
    sale_price:
      input.salePrice !== undefined
        ? input.salePrice
        : (existingProduct?.sale_price ?? null),
    status: existingProduct?.status ?? 'active',
  });

  const simStockSkus: StockSkuEntry[] = parseRows(
    allSkusRes?.results ?? [],
    StockSkuEntrySchema,
  ).filter((s) => s.id !== effectiveSkuId);
  simStockSkus.push({
    id: effectiveSkuId,
    product_id: effectiveProductId,
    color,
    sku_code: effectiveSkuCode,
    status: existingSku?.status ?? 'active',
  });

  const simAliases: SkuAliasRule[] = parseRows(
    allAliasesRes?.results ?? [],
    SkuAliasRuleSchema,
  );
  if (aliasSpec) {
    simAliases.push({
      channel: aliasSpec.channel,
      match_type: aliasSpec.matchType,
      raw_value_norm: aliasSpec.rawValueNorm,
      stock_sku_id: effectiveSkuId,
    });
  }

  const unresolvedLines = parseRows(unresolvedRes?.results ?? [], SaleLineRowSchema);
  const otherUnresolved = unresolvedLines.filter((l) => l.id !== input.saleLineId);
  const simProductById = new Map(simProducts.map((p) => [p.id, p]));

  const otherMarketplaceLines: SaleLineRow[] = [];
  const otherRawLines: RawSaleLine[] = [];
  const otherProductsNeedingCostSync = new Set<number>();

  for (const line of otherUnresolved) {
    const raw = toRawSaleLine(line);
    if (raw) {
      otherMarketplaceLines.push(line);
      otherRawLines.push(raw);
    } else if (
      line.product_id !== null &&
      line.product_id !== effectiveProductId &&
      line.unit_cost_snapshot === null &&
      simProductById.get(line.product_id)?.unit_cost != null
    ) {
      otherProductsNeedingCostSync.add(line.product_id);
    }
  }

  const { resolved: simResolved } =
    otherRawLines.length > 0
      ? resolveSaleLines(otherRawLines, {
          products: simProducts,
          stockSkus: simStockSkus,
          skuAliases: simAliases,
        })
      : { resolved: [] };

  // Build ONE atomic env.DB.batch([...]) for all writes.
  const statements: D1PreparedStatement[] = [
    db.prepare(`INSERT OR IGNORE INTO patterns (name) VALUES (?)`).bind(pattern),
    db.prepare(`INSERT OR IGNORE INTO colors (name) VALUES (?)`).bind(color),
  ];

  const productStmtIdx = statements.length;
  if (existingProduct) {
    const hasSalePrice = input.salePrice !== undefined ? 1 : 0;
    statements.push(
      db
        .prepare(
          `UPDATE products
           SET unit_cost = ?,
               name = COALESCE(?, name),
               sale_price = CASE WHEN ? = 1 THEN ? ELSE sale_price END,
               version = version + 1,
               updated_by = ?,
               updated_at = datetime('now')
           WHERE id = ?
           RETURNING id, product_code, pattern, name, unit_cost, sale_price, status, note,
                     version, created_by, updated_by, created_at, updated_at`,
        )
        .bind(
          input.unitCost,
          input.name ?? null,
          hasSalePrice,
          input.salePrice ?? null,
          input.userId,
          existingProduct.id,
        ),
    );
  } else {
    statements.push(
      db
        .prepare(
          `INSERT INTO products (
             product_code, pattern, name, unit_cost, sale_price, status, note, created_by, updated_by
           )
           VALUES (?, ?, ?, ?, ?, 'active', '', ?, ?)
           ON CONFLICT(product_code, pattern) DO UPDATE SET
             unit_cost = excluded.unit_cost,
             name = CASE WHEN excluded.name != '' THEN excluded.name ELSE products.name END,
             sale_price = COALESCE(excluded.sale_price, products.sale_price),
             version = products.version + 1,
             updated_by = excluded.updated_by,
             updated_at = datetime('now')
           RETURNING id, product_code, pattern, name, unit_cost, sale_price, status, note,
                     version, created_by, updated_by, created_at, updated_at`,
        )
        .bind(
          productCode,
          pattern,
          input.name ?? '',
          input.unitCost,
          input.salePrice ?? null,
          input.userId,
          input.userId,
        ),
    );
  }

  const skuStmtIdx = statements.length;
  if (existingSku) {
    statements.push(
      db
        .prepare(
          `SELECT id, product_id, color, sku_code, sku_code_norm, is_custom_sku, image_rel_path,
                  low_stock_threshold, status, note, version, created_by, updated_by, created_at, updated_at
           FROM stock_skus
           WHERE id = ?`,
        )
        .bind(existingSku.id),
    );
  } else {
    statements.push(
      db
        .prepare(
          `INSERT INTO stock_skus (
             product_id, color, sku_code, sku_code_norm, is_custom_sku,
             low_stock_threshold, status, note, created_by, updated_by
           )
           VALUES (
             (SELECT id FROM products WHERE product_code = ? AND pattern = ?),
             ?, ?, ?, ?, ?, 'active', '', ?, ?
           )
           ON CONFLICT(product_id, color) DO UPDATE SET
             updated_by = excluded.updated_by,
             updated_at = datetime('now')
           RETURNING id, product_id, color, sku_code, sku_code_norm, is_custom_sku, image_rel_path,
                     low_stock_threshold, status, note, version, created_by, updated_by, created_at, updated_at`,
        )
        .bind(
          productCode,
          pattern,
          color,
          skuCode,
          skuCodeNorm,
          isCustomSku ? 1 : 0,
          input.lowStockThreshold ?? 5,
          input.userId,
          input.userId,
        ),
    );
  }

  // Resolve triggering sale_line
  statements.push(
    db
      .prepare(
        `UPDATE sale_lines
         SET stock_sku_id = (
               SELECT ss.id
               FROM stock_skus ss
               JOIN products p ON p.id = ss.product_id
               WHERE p.product_code = ? AND p.pattern = ? AND ss.color = ?
             ),
             product_id = (
               SELECT id FROM products WHERE product_code = ? AND pattern = ?
             ),
             unit_cost_snapshot = ?,
             manual_override = 1,
             version = version + 1,
             resolved_by = ?,
             updated_at = datetime('now')
         WHERE id = ?`,
      )
      .bind(
        productCode,
        pattern,
        color,
        productCode,
        pattern,
        input.unitCost,
        input.userId,
        input.saleLineId,
      ),
  );

  // Optional SKU Alias upsert
  let aliasStmtIdx: number | null = null;
  if (aliasSpec) {
    aliasStmtIdx = statements.length;
    statements.push(
      db
        .prepare(
          `INSERT INTO sku_aliases (channel, match_type, raw_value_norm, stock_sku_id, created_by)
           VALUES (
             ?, ?, ?,
             (
               SELECT ss.id
               FROM stock_skus ss
               JOIN products p ON p.id = ss.product_id
               WHERE p.product_code = ? AND p.pattern = ? AND ss.color = ?
             ),
             ?
           )
           ON CONFLICT(COALESCE(channel, '*'), match_type, raw_value_norm) DO UPDATE SET
             stock_sku_id = excluded.stock_sku_id,
             created_by = excluded.created_by
           RETURNING id, channel, match_type, raw_value_norm, stock_sku_id, created_by, created_at`,
        )
        .bind(
          aliasSpec.channel,
          aliasSpec.matchType,
          aliasSpec.rawValueNorm,
          productCode,
          pattern,
          color,
          input.userId,
        ),
    );
  }

  // Backfill NULL unit_cost_snapshot on existing matched lines for this product
  let productCostSyncStmtIdx: number | null = null;
  if (input.unitCost !== null) {
    productCostSyncStmtIdx = statements.length;
    statements.push(
      db
        .prepare(
          `UPDATE sale_lines
           SET unit_cost_snapshot = ?,
               updated_at = datetime('now')
           WHERE product_id = (SELECT id FROM products WHERE product_code = ? AND pattern = ?)
             AND unit_cost_snapshot IS NULL`,
        )
        .bind(input.unitCost, productCode, pattern),
    );
  }

  // Re-match other unresolved lines inside the same atomic batch
  const rematchSkuStartIdx = statements.length;
  for (let i = 0; i < otherMarketplaceLines.length; i++) {
    const line = otherMarketplaceLines[i];
    const matched = simResolved[i];
    if (!line || !matched) {
      continue;
    }

    if (
      line.manual_override === 0 &&
      line.stock_sku_id === null &&
      matched.stock_sku_id !== null &&
      matched.product_id !== null
    ) {
      if (matched.stock_sku_id === effectiveSkuId) {
        statements.push(
          db
            .prepare(
              `UPDATE sale_lines
               SET stock_sku_id = (
                     SELECT ss.id
                     FROM stock_skus ss
                     JOIN products p ON p.id = ss.product_id
                     WHERE p.product_code = ? AND p.pattern = ? AND ss.color = ?
                   ),
                   product_id = (
                     SELECT id FROM products WHERE product_code = ? AND pattern = ?
                   ),
                   unit_cost_snapshot = ?,
                   version = version + 1,
                   updated_at = datetime('now')
               WHERE id = ?
                 AND manual_override = 0
                 AND stock_sku_id IS NULL`,
            )
            .bind(
              productCode,
              pattern,
              color,
              productCode,
              pattern,
              input.unitCost,
              line.id,
            ),
        );
      } else {
        statements.push(
          db
            .prepare(
              `UPDATE sale_lines
               SET stock_sku_id = ?,
                   product_id = ?,
                   unit_cost_snapshot = ?,
                   version = version + 1,
                   updated_at = datetime('now')
               WHERE id = ?
                 AND manual_override = 0
                 AND stock_sku_id IS NULL`,
            )
            .bind(
              matched.stock_sku_id,
              matched.product_id,
              matched.unit_cost_snapshot,
              line.id,
            ),
        );
      }
    } else if (
      line.product_id !== null &&
      line.product_id !== effectiveProductId &&
      line.unit_cost_snapshot === null &&
      simProductById.get(line.product_id)?.unit_cost != null
    ) {
      otherProductsNeedingCostSync.add(line.product_id);
    }
  }
  const rematchSkuEndIdx = statements.length;

  const rematchCostStartIdx = statements.length;
  for (const productId of otherProductsNeedingCostSync) {
    const unitCost = simProductById.get(productId)?.unit_cost ?? null;
    if (unitCost !== null) {
      statements.push(
        db
          .prepare(
            `UPDATE sale_lines
             SET unit_cost_snapshot = ?,
                 updated_at = datetime('now')
             WHERE product_id = ?
               AND unit_cost_snapshot IS NULL`,
          )
          .bind(unitCost, productId),
      );
    }
  }
  const rematchCostEndIdx = statements.length;

  let batchResults: D1Result[];
  try {
    batchResults = await db.batch(statements);
  } catch (err) {
    if (isSqliteUniqueError(err)) {
      throw new ApiError({
        status: 409,
        code: 'DUPLICATE_SKU',
        message: `SKU code "${skuCode}" already exists in the catalog.`,
      });
    }
    if (isSqliteForeignKeyError(err)) {
      throw new ApiError({
        status: 400,
        code: 'BAD_REQUEST',
        message: 'Quick-add references an invalid channel, pattern, or color.',
      });
    }
    throw err;
  }

  const productParsed = ProductRowSchema.safeParse(
    batchResults[productStmtIdx]?.results[0],
  );
  const stockSkuParsed = StockSkuRowSchema.safeParse(
    batchResults[skuStmtIdx]?.results[0],
  );
  if (!productParsed.success || !stockSkuParsed.success) {
    throw new ApiError({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Failed to load quick-added product or stock SKU.',
    });
  }

  const savedAlias =
    aliasStmtIdx !== null
      ? parseSkuAliasRow(batchResults[aliasStmtIdx]?.results[0])
      : null;

  const costSyncedCount =
    productCostSyncStmtIdx !== null
      ? (batchResults[productCostSyncStmtIdx]?.meta.changes ?? 0)
      : 0;

  let skuUpdatedCount = 0;
  for (let i = rematchSkuStartIdx; i < rematchSkuEndIdx; i++) {
    skuUpdatedCount += batchResults[i]?.meta.changes ?? 0;
  }

  let rematchCostSyncedCount = 0;
  for (let i = rematchCostStartIdx; i < rematchCostEndIdx; i++) {
    rematchCostSyncedCount += batchResults[i]?.meta.changes ?? 0;
  }

  return {
    product: productParsed.data,
    stockSku: stockSkuParsed.data,
    createdProduct: existingProduct === null,
    createdStockSku: existingSku === null,
    savedAlias,
    costSyncedCount,
    rematch: {
      scannedCount: otherUnresolved.length,
      skuUpdatedCount,
      costSyncedCount: rematchCostSyncedCount,
    },
  };
}
