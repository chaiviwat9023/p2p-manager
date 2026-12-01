import {
  DEFAULT_PATTERN,
  normalizeMatchKey,
  normalizePattern,
  parseSellerSku,
  resolveColor,
} from './normalization';
import type {
  AttentionIssueType,
  ColorAliasRule,
  MarketplaceChannel,
  ProductCatalogEntry,
  RawSaleLine,
  ResolvedSaleLine,
  SkuAliasRule,
  StockSkuEntry,
} from './types';

/** Raw marketplace status representing a cancelled order on both Shopee and TikTok. */
export const CANCELLED_ORDER_STATUS = 'ยกเลิกแล้ว';

export interface ResolutionContext {
  products: ProductCatalogEntry[];
  stockSkus: StockSkuEntry[];
  colors: string[];
  skuAliases: SkuAliasRule[];
  colorAliases: ColorAliasRule[];
}

export interface ProductAggregation {
  product_id: number | null;
  product_code: string | null;
  pattern: string;
  product_name: string;
  net_units_sold: number;
  cogs: number;
  estimated_revenue: number;
  unresolved_cost_lines: number;
  unmatched_color_units: number;
}

export interface ChannelAggregation {
  channel: MarketplaceChannel;
  total_lines: number;
  cancelled_lines: number;
  active_lines: number;
  net_units_sold: number;
  cogs: number;
  estimated_revenue: number;
  unresolved_cost_lines: number;
  unmatched_color_units: number;
}

export interface EngineSummary {
  total_lines: number;
  cancelled_lines: number;
  active_lines: number;
  net_units_sold: number;
  cogs: number;
  estimated_revenue: number;
  unresolved_cost_lines: number;
  unmatched_color_units: number;
  attention_lines: number;
  by_product: ProductAggregation[];
  by_channel: ChannelAggregation[];
}

function safeNonNegInt(value: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.trunc(n);
}

/**
 * Computes cancellation state and Net Units Sold for a marketplace Sale Line.
 *
 * - Trimmed status `ยกเลิกแล้ว` -> `{ is_cancelled: true, net_quantity: 0 }`.
 * - Any non-cancelled status (including Shopee refund-window statuses with embedded dates)
 *   -> `{ is_cancelled: false, net_quantity: max(quantity - returned_qty, 0) }`.
 */
export function computeNetUnits(
  orderStatusRaw: string,
  quantity: number,
  returnedQty: number,
): { is_cancelled: boolean; net_quantity: number } {
  const statusNorm = (orderStatusRaw ?? '').normalize('NFC').trim();
  if (statusNorm === CANCELLED_ORDER_STATUS) {
    return { is_cancelled: true, net_quantity: 0 };
  }

  const qty = safeNonNegInt(quantity);
  const ret = safeNonNegInt(returnedQty);
  return {
    is_cancelled: false,
    net_quantity: Math.max(0, qty - ret),
  };
}

function makeCodePatternKey(code: string, pattern: string): string {
  return `${normalizeMatchKey(code)}|${normalizeMatchKey(normalizePattern(pattern))}`;
}

function makeSkuAliasKey(
  channel: string | null,
  matchType: 'seller_sku' | 'product_name',
  rawValueNorm: string,
): string {
  const channelKey = channel == null ? '*' : normalizeMatchKey(channel);
  return `${channelKey}|${matchType}|${normalizeMatchKey(rawValueNorm)}`;
}

function makeStockSkuKey(productId: number, color: string): string {
  return `${productId}|${normalizeMatchKey(color)}`;
}

function resolveProductViaAliases(
  line: RawSaleLine,
  skuAliasMap: Map<string, number>,
  productById: Map<number, ProductCatalogEntry>,
): ProductCatalogEntry | null {
  const sellerSkuNorm = normalizeMatchKey(line.seller_sku_raw);
  const productNameNorm = normalizeMatchKey(line.product_name_raw);

  const candidateKeys: string[] = [];
  if (sellerSkuNorm.length > 0) {
    candidateKeys.push(
      makeSkuAliasKey(line.channel, 'seller_sku', sellerSkuNorm),
      makeSkuAliasKey(null, 'seller_sku', sellerSkuNorm),
    );
  }
  if (productNameNorm.length > 0) {
    candidateKeys.push(
      makeSkuAliasKey(line.channel, 'product_name', productNameNorm),
      makeSkuAliasKey(null, 'product_name', productNameNorm),
    );
  }

  for (const key of candidateKeys) {
    const productId = skuAliasMap.get(key);
    if (productId !== undefined) {
      const product = productById.get(productId);
      if (product !== undefined) {
        return product;
      }
    }
  }

  return null;
}

/**
 * Resolves raw marketplace Sale Lines against catalog Products, Stock SKUs, and teachable aliases,
 * computing Net Units Sold, COGS, Estimated Revenue, Needs Attention issues, and summary rollups.
 */
export function resolveSaleLines(
  lines: RawSaleLine[],
  ctx: ResolutionContext,
): { resolved: ResolvedSaleLine[]; summary: EngineSummary } {
  const productById = new Map<number, ProductCatalogEntry>();
  const productByCodePattern = new Map<string, ProductCatalogEntry>();

  for (const product of ctx.products) {
    productById.set(product.id, product);
    const cpKey = makeCodePatternKey(product.product_code, product.pattern);
    const existing = productByCodePattern.get(cpKey);
    if (!existing || (existing.status !== 'active' && product.status === 'active')) {
      productByCodePattern.set(cpKey, product);
    }
  }

  const skuAliasMap = new Map<string, number>();
  for (const rule of ctx.skuAliases) {
    const key = makeSkuAliasKey(rule.channel, rule.match_type, rule.raw_value_norm);
    if (normalizeMatchKey(rule.raw_value_norm).length > 0) {
      skuAliasMap.set(key, rule.product_id);
    }
  }

  const stockSkuMap = new Map<string, StockSkuEntry>();
  for (const stockSku of ctx.stockSkus) {
    const key = makeStockSkuKey(stockSku.product_id, stockSku.color);
    const existing = stockSkuMap.get(key);
    if (!existing || (existing.status !== 'active' && stockSku.status === 'active')) {
      stockSkuMap.set(key, stockSku);
    }
  }

  const resolved: ResolvedSaleLine[] = new Array(lines.length);
  let cancelledLines = 0;
  let activeLines = 0;
  let netUnitsSold = 0;
  let totalCogs = 0;
  let totalEstimatedRevenue = 0;
  let unresolvedCostLines = 0;
  let unmatchedColorUnits = 0;
  let attentionLines = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const { is_cancelled, net_quantity } = computeNetUnits(
      line.order_status_raw,
      line.quantity,
      line.returned_qty,
    );
    const { parsed_code, parsed_pattern } = parseSellerSku(line.seller_sku_raw);

    let product = resolveProductViaAliases(line, skuAliasMap, productById);
    if (product === null && parsed_code !== null) {
      product =
        productByCodePattern.get(makeCodePatternKey(parsed_code, parsed_pattern)) ?? null;
    }

    let stockSkuId: number | null = null;
    if (product !== null) {
      const matchedColor = resolveColor(line.variation_raw, ctx.colors, ctx.colorAliases);
      if (matchedColor !== null) {
        const stockSku = stockSkuMap.get(makeStockSkuKey(product.id, matchedColor));
        stockSkuId = stockSku?.id ?? null;
      }
    }

    // Cancelled or fully-returned (0-unit) lines do not clutter Needs Attention.
    const issues: AttentionIssueType[] = [];
    if (!is_cancelled && net_quantity > 0) {
      if (product === null && parsed_code === null) {
        issues.push('no_product_code');
      } else if (product === null || product.unit_cost === null) {
        issues.push('missing_product_or_cost');
      }

      if (product !== null && stockSkuId === null) {
        issues.push('unmatched_color');
      }
    }

    const unitCostSnapshot = product?.unit_cost ?? null;
    const cogs =
      unitCostSnapshot !== null
        ? net_quantity === 0
          ? 0
          : net_quantity * unitCostSnapshot
        : null;
    const estimatedRevenue =
      product?.sale_price != null
        ? net_quantity === 0
          ? 0
          : net_quantity * product.sale_price
        : null;

    if (is_cancelled) {
      cancelledLines += 1;
    } else {
      activeLines += 1;
    }

    netUnitsSold += net_quantity;
    if (cogs !== null) {
      totalCogs += cogs;
    } else if (!is_cancelled && net_quantity > 0) {
      unresolvedCostLines += 1;
    }

    if (estimatedRevenue !== null) {
      totalEstimatedRevenue += estimatedRevenue;
    }

    if (!is_cancelled && net_quantity > 0 && product !== null && stockSkuId === null) {
      unmatchedColorUnits += net_quantity;
    }

    if (issues.length > 0) {
      attentionLines += 1;
    }

    resolved[i] = {
      ...line,
      is_cancelled,
      parsed_code,
      parsed_pattern,
      net_quantity,
      product_id: product?.id ?? null,
      stock_sku_id: stockSkuId,
      unit_cost_snapshot: unitCostSnapshot,
      estimated_revenue: estimatedRevenue,
      cogs,
      issues,
    };
  }

  return {
    resolved,
    summary: {
      total_lines: resolved.length,
      cancelled_lines: cancelledLines,
      active_lines: activeLines,
      net_units_sold: netUnitsSold,
      cogs: totalCogs,
      estimated_revenue: totalEstimatedRevenue,
      unresolved_cost_lines: unresolvedCostLines,
      unmatched_color_units: unmatchedColorUnits,
      attention_lines: attentionLines,
      by_product: aggregateByProduct(resolved, ctx.products),
      by_channel: aggregateByChannel(resolved),
    },
  };
}

/**
 * Aggregates resolved Sale Lines by Product (or unresolved code/pattern bucket).
 */
export function aggregateByProduct(
  resolved: ResolvedSaleLine[],
  products: ProductCatalogEntry[] = [],
): ProductAggregation[] {
  const productById = new Map<number, ProductCatalogEntry>();
  for (const product of products) {
    productById.set(product.id, product);
  }

  const buckets = new Map<string, ProductAggregation>();

  for (const line of resolved) {
    const catalogProduct =
      line.product_id !== null ? productById.get(line.product_id) : undefined;
    const key =
      line.product_id !== null
        ? `id:${line.product_id}`
        : `unresolved:${line.parsed_code ?? '(none)'}|${line.parsed_pattern || DEFAULT_PATTERN}`;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        product_id: line.product_id,
        product_code: catalogProduct?.product_code ?? line.parsed_code,
        pattern: catalogProduct?.pattern ?? (line.parsed_pattern || DEFAULT_PATTERN),
        product_name:
          catalogProduct?.name ||
          line.product_name_raw ||
          (line.parsed_code ? `${line.parsed_code} ${line.parsed_pattern}` : '(unresolved)'),
        net_units_sold: 0,
        cogs: 0,
        estimated_revenue: 0,
        unresolved_cost_lines: 0,
        unmatched_color_units: 0,
      };
      buckets.set(key, bucket);
    }

    bucket.net_units_sold += line.net_quantity;
    if (line.cogs !== null) {
      bucket.cogs += line.cogs;
    } else if (!line.is_cancelled && line.net_quantity > 0) {
      bucket.unresolved_cost_lines += 1;
    }

    if (line.estimated_revenue !== null) {
      bucket.estimated_revenue += line.estimated_revenue;
    }

    if (
      !line.is_cancelled &&
      line.net_quantity > 0 &&
      line.product_id !== null &&
      line.stock_sku_id === null
    ) {
      bucket.unmatched_color_units += line.net_quantity;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => {
    if (b.cogs !== a.cogs) return b.cogs - a.cogs;
    if (b.net_units_sold !== a.net_units_sold) return b.net_units_sold - a.net_units_sold;
    const codeA = a.product_code ?? '';
    const codeB = b.product_code ?? '';
    if (codeA !== codeB) return codeA.localeCompare(codeB);
    return a.pattern.localeCompare(b.pattern);
  });
}

/**
 * Aggregates resolved Sale Lines by Marketplace Channel.
 */
export function aggregateByChannel(resolved: ResolvedSaleLine[]): ChannelAggregation[] {
  const buckets = new Map<MarketplaceChannel, ChannelAggregation>();

  for (const line of resolved) {
    let bucket = buckets.get(line.channel);
    if (!bucket) {
      bucket = {
        channel: line.channel,
        total_lines: 0,
        cancelled_lines: 0,
        active_lines: 0,
        net_units_sold: 0,
        cogs: 0,
        estimated_revenue: 0,
        unresolved_cost_lines: 0,
        unmatched_color_units: 0,
      };
      buckets.set(line.channel, bucket);
    }

    bucket.total_lines += 1;
    if (line.is_cancelled) {
      bucket.cancelled_lines += 1;
    } else {
      bucket.active_lines += 1;
    }

    bucket.net_units_sold += line.net_quantity;
    if (line.cogs !== null) {
      bucket.cogs += line.cogs;
    } else if (!line.is_cancelled && line.net_quantity > 0) {
      bucket.unresolved_cost_lines += 1;
    }

    if (line.estimated_revenue !== null) {
      bucket.estimated_revenue += line.estimated_revenue;
    }

    if (
      !line.is_cancelled &&
      line.net_quantity > 0 &&
      line.product_id !== null &&
      line.stock_sku_id === null
    ) {
      bucket.unmatched_color_units += line.net_quantity;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.channel.localeCompare(b.channel));
}
