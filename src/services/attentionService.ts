import {
  normalizeMatchKey,
  normalizePattern,
  resolveSaleLines,
  type RawSaleLine,
} from '../core';
import { isMarketplaceChannel } from '../core/types';
import {
  assignSaleLineStockSku,
  createProduct,
  createStockSku,
  dbClient,
  getProductByCodePattern,
  getStockSkuByProductAndColor,
  listUnresolvedSaleLinesForReMatch,
  syncUnitCostSnapshotsForProduct,
  updateProduct,
  upsertSkuAlias,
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
  skuUpdatedCount: number;
  costSyncedCount: number;
}

export interface AssignLineToStockSkuInput {
  lineId: number;
  stockSkuId: number;
  saveSkuAlias?: boolean;
  aliasMatchType?: SkuAliasMatchType;
  channelScope?: string | null;
  sellerSkuRaw?: string | null;
  productNameRaw?: string | null;
}

export interface AssignLineToStockSkuResult {
  savedAlias: SkuAliasRow | null;
  rematch: ReResolveResult;
}

export interface QuickAddProductSkuInput {
  product_code: string;
  pattern?: string;
  name?: string;
  color: string;
  unit_cost: number | null;
  sale_price?: number | null;
  sku_code?: string;
  is_custom_sku?: boolean;
  low_stock_threshold?: number;
  lineId?: number;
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

export interface UpdateProductCostInput {
  productId: number;
  unit_cost: number;
  sale_price?: number | null;
}

export interface UpdateProductCostResult {
  product: ProductRow;
  costSyncedCount: number;
  rematch: ReResolveResult;
}

function toRawSaleLine(row: SaleLineRow): RawSaleLine {
  if (!isMarketplaceChannel(row.channel)) {
    throw new Error(
      `Unsupported marketplace channel "${row.channel}" for sale_line id=${row.id}`,
    );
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

async function maybeSaveSkuAlias(
  stockSkuId: number,
  options: {
    saveSkuAlias?: boolean;
    aliasMatchType?: SkuAliasMatchType;
    channelScope?: string | null;
    sellerSkuRaw?: string | null;
    productNameRaw?: string | null;
  },
  db: DbClient,
): Promise<SkuAliasRow | null> {
  if (!options.saveSkuAlias) {
    return null;
  }

  const hasSellerSku = normalizeMatchKey(options.sellerSkuRaw).length > 0;
  const matchType: SkuAliasMatchType =
    options.aliasMatchType ?? (hasSellerSku ? 'seller_sku' : 'product_name');
  const rawValue =
    matchType === 'seller_sku' ? options.sellerSkuRaw : options.productNameRaw;
  const rawValueNorm = normalizeMatchKey(rawValue);

  if (rawValueNorm.length === 0) {
    return null;
  }

  return upsertSkuAlias(
    {
      channel: options.channelScope ?? null,
      match_type: matchType,
      raw_value_norm: rawValueNorm,
      stock_sku_id: stockSkuId,
    },
    db,
  );
}

/**
 * Re-runs pure 2-layer strict matching across all unresolved `sale_lines`
 * (`stock_sku_id IS NULL OR unit_cost_snapshot IS NULL`) and applies newly matched
 * Stock SKUs and missing cost snapshots without overwriting `manual_override = 1`.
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
      skuUpdatedCount: 0,
      costSyncedCount: 0,
    };
  }

  const marketplaceLines: SaleLineRow[] = [];
  const rawLines: RawSaleLine[] = [];
  const productById = new Map(ctx.products.map((p) => [p.id, p]));
  const productsNeedingCostSync = new Set<number>();

  for (const line of unresolvedLines) {
    if (isMarketplaceChannel(line.channel)) {
      marketplaceLines.push(line);
      rawLines.push(toRawSaleLine(line));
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

  let skuUpdatedCount = 0;
  let costSyncedCount = 0;

  for (let i = 0; i < marketplaceLines.length; i++) {
    const line = marketplaceLines[i];
    const matched = resolved[i];

    if (
      line.manual_override === 0 &&
      line.stock_sku_id === null &&
      matched.stock_sku_id !== null
    ) {
      await assignSaleLineStockSku(line.id, matched.stock_sku_id, false, db);
      skuUpdatedCount += 1;
    } else if (
      line.product_id !== null &&
      line.unit_cost_snapshot === null &&
      productById.get(line.product_id)?.unit_cost != null
    ) {
      productsNeedingCostSync.add(line.product_id);
    }
  }

  for (const productId of productsNeedingCostSync) {
    costSyncedCount += await syncUnitCostSnapshotsForProduct(productId, db);
  }

  return {
    scannedCount: unresolvedLines.length,
    skuUpdatedCount,
    costSyncedCount,
  };
}

/**
 * Atomically assigns a `sale_line` to a `Stock SKU` (`manual_override = 1`),
 * optionally saves a teachable `SKU Alias` pointing to `stock_sku_id`, and
 * re-resolves remaining unresolved lines.
 */
export async function assignLineToStockSku(
  input: AssignLineToStockSkuInput,
  db: DbClient = dbClient,
): Promise<AssignLineToStockSkuResult> {
  await assignSaleLineStockSku(input.lineId, input.stockSkuId, true, db);

  const savedAlias = await maybeSaveSkuAlias(
    input.stockSkuId,
    {
      saveSkuAlias: input.saveSkuAlias,
      aliasMatchType: input.aliasMatchType,
      channelScope: input.channelScope,
      sellerSkuRaw: input.sellerSkuRaw,
      productNameRaw: input.productNameRaw,
    },
    db,
  );

  const rematch = await reResolveAllUnresolvedLines(db);
  return { savedAlias, rematch };
}

/**
 * Creates or updates a Product `(product_code, pattern)` and its Stock SKU `(color)`
 * in one step, optionally assigns the triggering line and/or saves a `SKU Alias`,
 * syncs missing cost snapshots, and re-resolves all unresolved lines.
 */
export async function quickAddProductSkuAndResolve(
  input: QuickAddProductSkuInput,
  db: DbClient = dbClient,
): Promise<QuickAddProductSkuResult> {
  const productCode = String(input.product_code ?? '').normalize('NFC').trim();
  if (!productCode) {
    throw new Error('product_code must not be empty');
  }
  const color = String(input.color ?? '').normalize('NFC').trim();
  if (!color) {
    throw new Error('color must not be empty');
  }
  const pattern = normalizePattern(input.pattern);

  const existingProduct = await getProductByCodePattern(productCode, pattern, db);
  let product: ProductRow;

  if (existingProduct) {
    const patch: UpdateProductInput = {
      unit_cost: input.unit_cost,
    };
    if (input.name !== undefined) {
      patch.name = input.name;
    }
    if (input.sale_price !== undefined) {
      patch.sale_price = input.sale_price;
    }
    product = await updateProduct(existingProduct.id, patch, db);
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

  const existingSku = await getStockSkuByProductAndColor(product.id, color, db);
  const stockSku =
    existingSku ??
    (await createStockSku(
      {
        product_id: product.id,
        color,
        sku_code: input.sku_code,
        is_custom_sku: input.is_custom_sku,
        low_stock_threshold: input.low_stock_threshold ?? 5,
      },
      db,
    ));

  if (input.lineId !== undefined) {
    await assignSaleLineStockSku(input.lineId, stockSku.id, true, db);
  }

  const savedAlias = await maybeSaveSkuAlias(
    stockSku.id,
    {
      saveSkuAlias: input.saveSkuAlias,
      aliasMatchType: input.aliasMatchType,
      channelScope: input.channelScope,
      sellerSkuRaw: input.sellerSkuRaw,
      productNameRaw: input.productNameRaw,
    },
    db,
  );

  const costSyncedCount = await syncUnitCostSnapshotsForProduct(product.id, db);
  const rematch = await reResolveAllUnresolvedLines(db);

  return {
    product,
    stockSku,
    createdProduct: existingProduct === null,
    createdStockSku: existingSku === null,
    savedAlias,
    costSyncedCount,
    rematch,
  };
}

/**
 * Updates `unit_cost` (and optional `sale_price`) on an existing Product,
 * backfills NULL `unit_cost_snapshot` values on existing matched `sale_lines`,
 * and re-resolves remaining unresolved lines.
 */
export async function updateProductCostAndResolve(
  input: UpdateProductCostInput,
  db: DbClient = dbClient,
): Promise<UpdateProductCostResult> {
  const patch: UpdateProductInput = {
    unit_cost: input.unit_cost,
  };
  if (input.sale_price !== undefined) {
    patch.sale_price = input.sale_price;
  }

  const product = await updateProduct(input.productId, patch, db);
  const costSyncedCount = await syncUnitCostSnapshotsForProduct(product.id, db);
  const rematch = await reResolveAllUnresolvedLines(db);

  return {
    product,
    costSyncedCount,
    rematch,
  };
}
