import { DEFAULT_PATTERN, normalizeMatchKey } from './normalization';
import type {
  AttentionIssueType,
  MarketplaceChannel,
  ProductCatalogEntry,
  RawSaleLine,
  ResolvedSaleLine,
  SkuAliasMatchType,
  SkuAliasRule,
  StockSkuEntry,
  TimeGranularity,
} from './types';

/** Raw marketplace status representing a cancelled order on both Shopee and TikTok. */
export const CANCELLED_ORDER_STATUS = 'ยกเลิกแล้ว';

const THAI_SHORT_MONTHS = [
  'ม.ค.',
  'ก.พ.',
  'มี.ค.',
  'เม.ย.',
  'พ.ค.',
  'มิ.ย.',
  'ก.ค.',
  'ส.ค.',
  'ก.ย.',
  'ต.ค.',
  'พ.ย.',
  'ธ.ค.',
] as const;

const ISO_DATE_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_MONTH_KEY_RE = /^(\d{4})-(\d{2})$/;

export interface ResolutionContext {
  products: ProductCatalogEntry[];
  stockSkus: StockSkuEntry[];
  skuAliases: SkuAliasRule[];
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
}

export interface EngineSummary {
  total_lines: number;
  cancelled_lines: number;
  active_lines: number;
  net_units_sold: number;
  cogs: number;
  estimated_revenue: number;
  unresolved_cost_lines: number;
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

function makeSkuAliasKey(
  channel: string | null,
  matchType: SkuAliasMatchType,
  rawValueNorm: string,
): string {
  const channelKey = channel == null ? '*' : normalizeMatchKey(channel);
  return `${channelKey}|${matchType}|${normalizeMatchKey(rawValueNorm)}`;
}

function resolveStockSkuViaAliases(
  line: RawSaleLine,
  skuAliasMap: Map<string, number>,
  stockSkuById: Map<number, StockSkuEntry>,
): StockSkuEntry | null {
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
    const stockSkuId = skuAliasMap.get(key);
    if (stockSkuId !== undefined) {
      const stockSku = stockSkuById.get(stockSkuId);
      if (stockSku !== undefined) {
        return stockSku;
      }
    }
  }

  return null;
}

/**
 * Resolves raw marketplace Sale Lines against standardized Stock SKUs and teachable SKU Aliases
 * using a strict 2-layer exact lookup:
 * 1. Exact normalized match of `seller_sku_raw` against `stockSkus[].sku_code`.
 * 2. Exact normalized match on `skuAliases` (`channel|seller_sku` -> `*|seller_sku` -> `channel|product_name` -> `*|product_name`).
 *
 * Computes Net Units Sold, COGS, Estimated Revenue, Needs Attention issues (`unmatched_sku` | `missing_cost`),
 * and summary rollups.
 */
export function resolveSaleLines(
  lines: RawSaleLine[],
  ctx: ResolutionContext,
): { resolved: ResolvedSaleLine[]; summary: EngineSummary } {
  const productById = new Map<number, ProductCatalogEntry>();
  for (const product of ctx.products) {
    productById.set(product.id, product);
  }

  const stockSkuById = new Map<number, StockSkuEntry>();
  const stockSkuByCodeNorm = new Map<string, StockSkuEntry>();
  for (const stockSku of ctx.stockSkus) {
    stockSkuById.set(stockSku.id, stockSku);
    const codeNorm = normalizeMatchKey(stockSku.sku_code);
    if (codeNorm.length > 0) {
      const existing = stockSkuByCodeNorm.get(codeNorm);
      if (!existing || (existing.status !== 'active' && stockSku.status === 'active')) {
        stockSkuByCodeNorm.set(codeNorm, stockSku);
      }
    }
  }

  const skuAliasMap = new Map<string, number>();
  for (const rule of ctx.skuAliases) {
    if (normalizeMatchKey(rule.raw_value_norm).length > 0) {
      const key = makeSkuAliasKey(rule.channel, rule.match_type, rule.raw_value_norm);
      skuAliasMap.set(key, rule.stock_sku_id);
    }
  }

  const resolved: ResolvedSaleLine[] = new Array(lines.length);
  let cancelledLines = 0;
  let activeLines = 0;
  let netUnitsSold = 0;
  let totalCogs = 0;
  let totalEstimatedRevenue = 0;
  let unresolvedCostLines = 0;
  let attentionLines = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const { is_cancelled, net_quantity } = computeNetUnits(
      line.order_status_raw,
      line.quantity,
      line.returned_qty,
    );

    // Layer 1: Exact normalized match on stock_skus.sku_code
    const sellerSkuNorm = normalizeMatchKey(line.seller_sku_raw);
    let matchedStockSku: StockSkuEntry | null =
      sellerSkuNorm.length > 0 ? (stockSkuByCodeNorm.get(sellerSkuNorm) ?? null) : null;

    // Layer 2: Exact normalized match on sku_aliases -> stock_sku_id
    if (matchedStockSku === null) {
      matchedStockSku = resolveStockSkuViaAliases(line, skuAliasMap, stockSkuById);
    }

    // Atomic parent Product lookup
    const product =
      matchedStockSku !== null ? (productById.get(matchedStockSku.product_id) ?? null) : null;
    if (product === null) {
      matchedStockSku = null;
    }

    // Cancelled or fully-returned (0-unit) lines do not clutter Needs Attention.
    const issues: AttentionIssueType[] = [];
    if (!is_cancelled && net_quantity > 0) {
      if (matchedStockSku === null || product === null) {
        issues.push('unmatched_sku');
      } else if (product.unit_cost === null) {
        issues.push('missing_cost');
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

    if (issues.length > 0) {
      attentionLines += 1;
    }

    resolved[i] = {
      ...line,
      is_cancelled,
      net_quantity,
      product_id: product?.id ?? null,
      stock_sku_id: matchedStockSku?.id ?? null,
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
      attention_lines: attentionLines,
      by_product: aggregateByProduct(resolved, ctx.products),
      by_channel: aggregateByChannel(resolved),
    },
  };
}

/**
 * Aggregates resolved Sale Lines by Product (or unresolved Seller SKU / Product Name bucket).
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
        : `unresolved:${normalizeMatchKey(line.seller_sku_raw) || normalizeMatchKey(line.product_name_raw) || DEFAULT_PATTERN}`;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        product_id: line.product_id,
        product_code: catalogProduct?.product_code ?? null,
        pattern: catalogProduct?.pattern ?? DEFAULT_PATTERN,
        product_name:
          catalogProduct?.name ||
          line.product_name_raw ||
          line.seller_sku_raw ||
          '(unresolved)',
        net_units_sold: 0,
        cogs: 0,
        estimated_revenue: 0,
        unresolved_cost_lines: 0,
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
  }

  return Array.from(buckets.values()).sort((a, b) => a.channel.localeCompare(b.channel));
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

function parseIsoCalendarDate(
  isoDate: string,
): { year: number; month: number; day: number } | null {
  const prefix = (isoDate ?? '').trim().slice(0, 10);
  const match = ISO_DATE_PREFIX_RE.exec(prefix);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  // Validate exact calendar date using pure UTC integer math (never pass YYYY-MM-DD to new Date)
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  return { year, month, day };
}

/**
 * Computes a timezone-safe calendar bucket key from an ISO date or timestamp prefix:
 * - `day`: `YYYY-MM-DD`
 * - `week`: Monday-start `YYYY-MM-DD`
 * - `month`: `YYYY-MM`
 *
 * Returns `''` if `isoDate` does not start with a valid calendar `YYYY-MM-DD` prefix.
 */
export function getPeriodBucketKey(
  isoDate: string,
  granularity: TimeGranularity,
): string {
  const parsed = parseIsoCalendarDate(isoDate);
  if (!parsed) return '';

  const { year, month, day } = parsed;
  switch (granularity) {
    case 'day':
      return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
    case 'month':
      return `${pad4(year)}-${pad2(month)}`;
    case 'week': {
      // Monday-start week key via pure UTC integer arithmetic
      const utcDate = new Date(Date.UTC(year, month - 1, day));
      const daysSinceMonday = (utcDate.getUTCDay() + 6) % 7;
      const monday = new Date(Date.UTC(year, month - 1, day - daysSinceMonday));
      return `${pad4(monday.getUTCFullYear())}-${pad2(monday.getUTCMonth() + 1)}-${pad2(monday.getUTCDate())}`;
    }
    default: {
      const _exhaustive: never = granularity;
      return _exhaustive;
    }
  }
}

/**
 * Formats a calendar bucket key (`YYYY-MM-DD` or `YYYY-MM`) into a concise Thai display label.
 */
export function formatPeriodBucketLabel(
  key: string,
  granularity: TimeGranularity,
): string {
  const trimmed = (key ?? '').trim();
  if (trimmed.length === 0) return '';

  switch (granularity) {
    case 'month': {
      const match = ISO_MONTH_KEY_RE.exec(trimmed);
      if (!match) return trimmed;
      const year = Number(match[1]);
      const month = Number(match[2]);
      if (month < 1 || month > 12) return trimmed;
      return `${THAI_SHORT_MONTHS[month - 1]} ${year}`;
    }
    case 'day': {
      const parsed = parseIsoCalendarDate(trimmed);
      if (!parsed) return trimmed;
      const { year, month, day } = parsed;
      return `${day} ${THAI_SHORT_MONTHS[month - 1]} ${year}`;
    }
    case 'week': {
      const parsed = parseIsoCalendarDate(trimmed);
      if (!parsed) return trimmed;
      const { year, month, day } = parsed;
      // Week range: Monday (key) through Sunday (+6 days)
      const end = new Date(Date.UTC(year, month - 1, day + 6));
      const endYear = end.getUTCFullYear();
      const endMonth = end.getUTCMonth() + 1;
      const endDay = end.getUTCDate();

      if (year === endYear && month === endMonth) {
        return `${day}–${endDay} ${THAI_SHORT_MONTHS[month - 1]} ${year}`;
      }
      if (year === endYear) {
        return `${day} ${THAI_SHORT_MONTHS[month - 1]}–${endDay} ${THAI_SHORT_MONTHS[endMonth - 1]} ${year}`;
      }
      return `${day} ${THAI_SHORT_MONTHS[month - 1]} ${year}–${endDay} ${THAI_SHORT_MONTHS[endMonth - 1]} ${endYear}`;
    }
    default: {
      const _exhaustive: never = granularity;
      return _exhaustive;
    }
  }
}
