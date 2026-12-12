import {
  deleteSkuAlias,
  listNeedsAttention,
  listSkuAliases,
  quickAddAttentionLine,
  reResolveAttentionLines,
  resolveAttentionLine,
  updateProduct,
  upsertSkuAlias,
  type AttentionLineRow,
  type ProductRow,
  type QuickAddSaleLineResult,
  type ReResolveResult,
  type ResolveSaleLineResult,
  type SkuAliasRow,
  type UpsertSkuAliasInput,
} from '../api/client';
import type { AttentionIssueType, SkuAliasMatchType } from '../core/types';

export type {
  AttentionLineRow,
  QuickAddSaleLineResult as QuickAddProductSkuResult,
  ReResolveResult,
  ResolveSaleLineResult as AssignLineToStockSkuResult,
  SkuAliasRow,
  UpsertSkuAliasInput,
};

export { deleteSkuAlias, listSkuAliases, upsertSkuAlias };

export interface AssignLineToStockSkuInput {
  lineId: number;
  stockSkuId: number;
  version: number;
  saveSkuAlias?: boolean;
  aliasMatchType?: SkuAliasMatchType;
  channelScope?: string | null;
  sellerSkuRaw?: string | null;
  productNameRaw?: string | null;
}

export interface QuickAddProductSkuInput {
  lineId: number;
  product_code: string;
  pattern?: string;
  name?: string;
  color: string;
  unit_cost: number | null;
  sale_price?: number | null;
  sku_code?: string;
  is_custom_sku?: boolean;
  low_stock_threshold?: number;
  version?: number;
  saveSkuAlias?: boolean;
  aliasMatchType?: SkuAliasMatchType;
  channelScope?: string | null;
  sellerSkuRaw?: string | null;
  productNameRaw?: string | null;
}

export interface UpdateProductCostInput {
  productId: number;
  version: number;
  unit_cost: number;
  sale_price?: number | null;
}

export interface UpdateProductCostResult {
  product: ProductRow;
  rematch: ReResolveResult;
}

/**
 * Lists unresolved `sale_lines` needing attention (`unmatched_sku` and/or `missing_cost`).
 */
export async function listNeedsAttentionLines(
  filter?: AttentionIssueType,
): Promise<AttentionLineRow[]> {
  return listNeedsAttention(filter);
}

/**
 * Re-runs server-side matching across all unresolved `sale_lines` via `POST /api/attention/re-resolve`.
 */
export async function reResolveAllUnresolvedLines(): Promise<ReResolveResult> {
  return reResolveAttentionLines();
}

/**
 * Assigns a `sale_line` to a `Stock SKU` (`manual_override = 1`) with optimistic locking,
 * optionally saves a teachable `SKU Alias`, and re-resolves remaining unresolved lines server-side.
 */
export async function assignLineToStockSku(
  input: AssignLineToStockSkuInput,
): Promise<ResolveSaleLineResult> {
  return resolveAttentionLine(input.lineId, {
    stock_sku_id: input.stockSkuId,
    version: input.version,
    save_sku_alias: input.saveSkuAlias,
    alias_match_type: input.aliasMatchType,
    channel_scope: input.channelScope,
    seller_sku_raw: input.sellerSkuRaw,
    product_name_raw: input.productNameRaw,
  });
}

/**
 * Atomically creates/updates a `Product` + `Stock SKU`, resolves the triggering `sale_line`,
 * optionally saves a `SKU Alias`, and re-resolves remaining unresolved lines server-side.
 */
export async function quickAddProductSkuAndResolve(
  input: QuickAddProductSkuInput,
): Promise<QuickAddSaleLineResult> {
  return quickAddAttentionLine(input.lineId, {
    product_code: input.product_code,
    pattern: input.pattern,
    name: input.name,
    color: input.color,
    unit_cost: input.unit_cost,
    sale_price: input.sale_price,
    sku_code: input.sku_code,
    is_custom_sku: input.is_custom_sku,
    low_stock_threshold: input.low_stock_threshold,
    version: input.version,
    save_sku_alias: input.saveSkuAlias,
    alias_match_type: input.aliasMatchType,
    channel_scope: input.channelScope,
    seller_sku_raw: input.sellerSkuRaw,
    product_name_raw: input.productNameRaw,
  });
}

/**
 * Updates `unit_cost` (and optional `sale_price`) on an existing `Product` via `PATCH /api/products/:id`
 * (which backfills `NULL` `unit_cost_snapshot` values on matched `sale_lines`) and triggers
 * `POST /api/attention/re-resolve`.
 */
export async function updateProductCostAndResolve(
  input: UpdateProductCostInput,
): Promise<UpdateProductCostResult> {
  const product = await updateProduct(input.productId, {
    version: input.version,
    unit_cost: input.unit_cost,
    ...(input.sale_price !== undefined ? { sale_price: input.sale_price } : {}),
  });
  const rematch = await reResolveAttentionLines();
  return { product, rematch };
}
