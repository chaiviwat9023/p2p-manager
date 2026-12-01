import {
  normalizeMatchKey,
  normalizePattern,
  resolveColor,
  resolveSaleLines,
  type MarketplaceChannel,
  type RawSaleLine,
  type StockSkuEntry,
} from '../core';
import {
  assignSaleLineColor,
  assignSaleLineProduct,
  createProduct,
  createStockSku,
  dbClient,
  getProductByCodePattern,
  getStockSkuByProductAndColor,
  listUnresolvedSaleLinesForReMatch,
  syncUnitCostSnapshotsForProduct,
  updateProduct,
  upsertColorAlias,
  upsertSkuAlias,
  type ColorAliasRow,
  type DbClient,
  type ProductRow,
  type SaleLineRow,
  type SkuAliasMatchType,
  type SkuAliasRow,
  type StockSkuRow,
  type UpdateProductInput,
} from '../db';
import { buildResolutionContext } from './importService';

export interface ReResolveResult {
  scannedCount: number;
  productUpdatedCount: number;
  colorUpdatedCount: number;
  costSyncedCount: number;
}

export interface QuickAddProductInput {
  product_code: string;
  pattern?: string;
  name?: string;
  unit_cost: number | null;
  sale_price?: number | null;
}

export interface QuickAddProductResult {
  product: ProductRow;
  created: boolean;
  costSyncedCount: number;
  rematch: ReResolveResult;
}

export interface AssignLineToProductInput {
  lineId: number;
  productId: number;
  saveSkuAlias?: boolean;
  aliasMatchType?: SkuAliasMatchType;
  channelScope?: string | null;
  sellerSkuRaw?: string | null;
  productNameRaw?: string | null;
}

export interface AssignLineToProductResult {
  savedAlias: SkuAliasRow | null;
  rematch: ReResolveResult;
}

export interface ResolveLineColorInput {
  lineId: number;
  productId: number;
  color: string;
  variationRaw?: string | null;
  saveColorAlias?: boolean;
  lowStockThreshold?: number;
}

export interface ResolveLineColorResult {
  stockSku: StockSkuRow;
  createdStockSku: boolean;
  savedAlias: ColorAliasRow | null;
  rematch: ReResolveResult | null;
}

function toRawSaleLine(row: SaleLineRow): RawSaleLine {
  return {
    channel: row.channel as MarketplaceChannel,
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

function makeStockSkuKey(productId: number, color: string): string {
  return `${productId}|${normalizeMatchKey(color)}`;
}

/**
 * Re-runs pure matching rules across all unresolved `sale_lines` (`product_id IS NULL OR stock_sku_id IS NULL`)
 * and applies newly matched products, cost snapshots, and Stock SKUs without overwriting manual overrides.
 */
export async function reResolveAllUnresolvedLines(
  db: DbClient = dbClient,
): Promise<ReResolveResult> {
  const [unresolvedLines, ctx] = await Promise.all([
    listUnresolvedSaleLinesForReMatch(db),
    buildResolutionContext(db),
  ]);

  if (unresolvedLines.length === 0) {
    return {
      scannedCount: 0,
      productUpdatedCount: 0,
      colorUpdatedCount: 0,
      costSyncedCount: 0,
    };
  }

  const rawLines = unresolvedLines.map(toRawSaleLine);
  const { resolved } = resolveSaleLines(rawLines, ctx);

  const productById = new Map(ctx.products.map((p) => [p.id, p]));
  const stockSkuMap = new Map<string, StockSkuEntry>();
  for (const sku of ctx.stockSkus) {
    const key = makeStockSkuKey(sku.product_id, sku.color);
    const existing = stockSkuMap.get(key);
    if (!existing || (existing.status !== 'active' && sku.status === 'active')) {
      stockSkuMap.set(key, sku);
    }
  }

  let productUpdatedCount = 0;
  let colorUpdatedCount = 0;
  let costSyncedCount = 0;
  const productsNeedingCostSync = new Set<number>();

  for (let i = 0; i < unresolvedLines.length; i++) {
    const line = unresolvedLines[i];
    const matched = resolved[i];

    let effectiveProductId = line.product_id;

    if (
      line.manual_product_override === 0 &&
      line.product_id === null &&
      matched.product_id !== null
    ) {
      await assignSaleLineProduct(line.id, matched.product_id, false, db);
      productUpdatedCount += 1;
      effectiveProductId = matched.product_id;
    } else if (
      line.product_id !== null &&
      line.unit_cost_snapshot === null &&
      productById.get(line.product_id)?.unit_cost != null
    ) {
      productsNeedingCostSync.add(line.product_id);
    }

    if (
      line.stock_sku_id === null &&
      line.manual_color_override === 0 &&
      effectiveProductId !== null
    ) {
      let targetStockSkuId: number | null = null;
      if (effectiveProductId === matched.product_id) {
        targetStockSkuId = matched.stock_sku_id;
      } else {
        const matchedColor = resolveColor(
          line.variation_raw,
          ctx.colors,
          ctx.colorAliases,
        );
        if (matchedColor !== null) {
          targetStockSkuId =
            stockSkuMap.get(makeStockSkuKey(effectiveProductId, matchedColor))?.id ??
            null;
        }
      }

      if (targetStockSkuId !== null) {
        await assignSaleLineColor(line.id, targetStockSkuId, false, db);
        colorUpdatedCount += 1;
      }
    }
  }

  for (const productId of productsNeedingCostSync) {
    costSyncedCount += await syncUnitCostSnapshotsForProduct(productId, db);
  }

  return {
    scannedCount: unresolvedLines.length,
    productUpdatedCount,
    colorUpdatedCount,
    costSyncedCount,
  };
}

/**
 * Quick-Adds a Product `(product_code, pattern)` (or updates `unit_cost` on an existing one),
 * syncs `unit_cost_snapshot`, and re-resolves all unresolved `sale_lines`.
 */
export async function quickAddProductAndResolve(
  input: QuickAddProductInput,
  db: DbClient = dbClient,
): Promise<QuickAddProductResult> {
  const productCode = String(input.product_code ?? '').normalize('NFC').trim();
  if (!productCode) {
    throw new Error('product_code must not be empty');
  }
  const pattern = normalizePattern(input.pattern);

  const existing = await getProductByCodePattern(productCode, pattern, db);
  let product: ProductRow;

  if (existing) {
    const patch: UpdateProductInput = {
      unit_cost: input.unit_cost,
    };
    if (input.name !== undefined) {
      patch.name = input.name;
    }
    if (input.sale_price !== undefined) {
      patch.sale_price = input.sale_price;
    }
    product = await updateProduct(existing.id, patch, db);
  } else {
    product = await createProduct(
      {
        product_code: productCode,
        pattern,
        name: input.name ?? '',
        unit_cost: input.unit_cost,
        sale_price: input.sale_price ?? null,
      },
      db,
    );
  }

  const costSyncedCount = await syncUnitCostSnapshotsForProduct(product.id, db);
  const rematch = await reResolveAllUnresolvedLines(db);

  return {
    product,
    created: !existing,
    costSyncedCount,
    rematch,
  };
}

/**
 * Manually assigns a `sale_line` to a `Product` (`manual_product_override = 1`),
 * optionally saves a teachable `SKU Alias`, and re-resolves remaining unresolved lines.
 */
export async function assignLineToProduct(
  input: AssignLineToProductInput,
  db: DbClient = dbClient,
): Promise<AssignLineToProductResult> {
  await assignSaleLineProduct(input.lineId, input.productId, true, db);

  let savedAlias: SkuAliasRow | null = null;
  if (input.saveSkuAlias) {
    const hasSellerSku = normalizeMatchKey(input.sellerSkuRaw).length > 0;
    const matchType: SkuAliasMatchType =
      input.aliasMatchType ?? (hasSellerSku ? 'seller_sku' : 'product_name');
    const rawValue =
      matchType === 'seller_sku' ? input.sellerSkuRaw : input.productNameRaw;
    const rawValueNorm = normalizeMatchKey(rawValue);

    if (rawValueNorm.length > 0) {
      savedAlias = await upsertSkuAlias(
        {
          channel: input.channelScope ?? null,
          match_type: matchType,
          raw_value_norm: rawValueNorm,
          product_id: input.productId,
        },
        db,
      );
    }
  }

  const rematch = await reResolveAllUnresolvedLines(db);
  return { savedAlias, rematch };
}

/**
 * Ensures `(productId, color)` exists in `stock_skus`, assigns the `sale_line`
 * (`manual_color_override = 1`), and optionally saves a teachable `Color Alias`
 * before re-resolving other unresolved lines.
 */
export async function resolveLineColor(
  input: ResolveLineColorInput,
  db: DbClient = dbClient,
): Promise<ResolveLineColorResult> {
  const colorName = String(input.color ?? '').normalize('NFC').trim();
  if (!colorName) {
    throw new Error('color must not be empty');
  }

  const existingSku = await getStockSkuByProductAndColor(
    input.productId,
    colorName,
    db,
  );
  const createdStockSku = existingSku === null;
  const stockSku =
    existingSku ??
    (await createStockSku(
      {
        product_id: input.productId,
        color: colorName,
        low_stock_threshold: input.lowStockThreshold ?? 5,
      },
      db,
    ));

  await assignSaleLineColor(input.lineId, stockSku.id, true, db);

  let savedAlias: ColorAliasRow | null = null;
  let rematch: ReResolveResult | null = null;
  const variationNorm = normalizeMatchKey(input.variationRaw);

  if (input.saveColorAlias && variationNorm.length > 0) {
    savedAlias = await upsertColorAlias(
      {
        raw_variation_norm: variationNorm,
        color: colorName,
      },
      db,
    );
    rematch = await reResolveAllUnresolvedLines(db);
  }

  return {
    stockSku,
    createdStockSku,
    savedAlias,
    rematch,
  };
}
