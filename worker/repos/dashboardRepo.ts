import { z } from 'zod';
import {
  formatPeriodBucketLabel,
  getPeriodBucketKey,
  type ProductAggregation,
} from '../../src/core/engine';
import { DEFAULT_PATTERN, normalizeMatchKey } from '../../src/core/normalization';
import type { TimeGranularity, TimeSeriesPoint } from '../../src/core/types';
import { ApiError } from '../lib/errors';

export type DashboardTimeSeriesRow = TimeSeriesPoint;
export type DashboardProductRow = ProductAggregation;

export interface DashboardChannelRow {
  channel: string;
  net_units_sold: number;
  cogs: number;
  estimated_revenue: number;
  unresolved_cost_lines: number;
}

export interface DashboardSummary {
  net_units_sold: number;
  total_cogs: number;
  total_estimated_revenue: number;
  unresolved_cost_lines: number;
  by_period: DashboardTimeSeriesRow[];
  by_product: DashboardProductRow[];
  by_channel: DashboardChannelRow[];
}

export interface DashboardFilter {
  startDate?: string;
  endDate?: string;
  channel?: string;
  granularity?: TimeGranularity;
}

const MarketplaceDashboardRowSchema = z.object({
  occurred_at: z.string(),
  channel: z.string(),
  product_id: z.number().int().nullable(),
  stock_sku_id: z.number().int().nullable(),
  seller_sku_raw: z.string().nullable(),
  product_name_raw: z.string(),
  net_quantity: z.number(),
  unit_cost_snapshot: z.number().nullable(),
  catalog_product_code: z.string().nullable(),
  catalog_pattern: z.string().nullable(),
  catalog_product_name: z.string().nullable(),
  catalog_unit_cost: z.number().nullable(),
  catalog_sale_price: z.number().nullable(),
});

const ManualSaleDashboardRowSchema = z.object({
  occurred_at: z.string(),
  channel: z.string(),
  quantity: z.number(),
  product_id: z.number().int(),
  product_code: z.string(),
  pattern: z.string(),
  product_name: z.string(),
  unit_cost: z.number().nullable(),
  sale_price: z.number().nullable(),
});

function parseRows<T>(schema: z.ZodType<T>, rows: unknown[]): T[] {
  const parsed: T[] = [];
  for (const row of rows) {
    const result = schema.safeParse(row);
    if (!result.success) {
      throw new ApiError({
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'Unexpected dashboard query row shape.',
      });
    }
    parsed.push(result.data);
  }
  return parsed;
}

function normalizeStartBound(startDate: string): string {
  const trimmed = startDate.trim().replace(' ', 'T');
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00` : trimmed;
}

function normalizeEndBound(endDate: string): string {
  const trimmed = endDate.trim().replace(' ', 'T');
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T23:59:59` : trimmed;
}

function getOrCreateProductBucket(
  map: Map<string, DashboardProductRow>,
  key: string,
  init: Omit<
    DashboardProductRow,
    'net_units_sold' | 'cogs' | 'estimated_revenue' | 'unresolved_cost_lines'
  >,
): DashboardProductRow {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = {
      ...init,
      net_units_sold: 0,
      cogs: 0,
      estimated_revenue: 0,
      unresolved_cost_lines: 0,
    };
    map.set(key, bucket);
  }
  return bucket;
}

function getOrCreateChannelBucket(
  map: Map<string, DashboardChannelRow>,
  channel: string,
): DashboardChannelRow {
  let bucket = map.get(channel);
  if (!bucket) {
    bucket = {
      channel,
      net_units_sold: 0,
      cogs: 0,
      estimated_revenue: 0,
      unresolved_cost_lines: 0,
    };
    map.set(channel, bucket);
  }
  return bucket;
}

function getOrCreatePeriodBucket(
  map: Map<string, DashboardTimeSeriesRow>,
  bucketKey: string,
  granularity: TimeGranularity,
): DashboardTimeSeriesRow {
  let bucket = map.get(bucketKey);
  if (!bucket) {
    bucket = {
      bucket_key: bucketKey,
      label: formatPeriodBucketLabel(bucketKey, granularity),
      net_units_sold: 0,
      cogs: 0,
      estimated_revenue: 0,
      unresolved_cost_lines: 0,
    };
    map.set(bucketKey, bucket);
  }
  return bucket;
}

export async function getDashboardSummary(
  db: D1Database,
  filter: DashboardFilter = {},
): Promise<DashboardSummary> {
  const granularity: TimeGranularity = filter.granularity ?? 'day';

  const saleConditions = ['sl.is_cancelled = 0', 'sl.net_quantity > 0'];
  const saleParams: string[] = [];

  const manualConditions = ["sm.movement_type = 'ขาย'", 'sm.voided_at IS NULL'];
  const manualParams: string[] = [];

  if (filter.startDate && filter.startDate.trim().length > 0) {
    const startBound = normalizeStartBound(filter.startDate);
    saleConditions.push(
      "REPLACE(COALESCE(sl.order_date, ib.imported_at), ' ', 'T') >= ?",
    );
    saleParams.push(startBound);
    manualConditions.push("REPLACE(sm.occurred_at, ' ', 'T') >= ?");
    manualParams.push(startBound);
  }

  if (filter.endDate && filter.endDate.trim().length > 0) {
    const endBound = normalizeEndBound(filter.endDate);
    saleConditions.push(
      "REPLACE(COALESCE(sl.order_date, ib.imported_at), ' ', 'T') <= ?",
    );
    saleParams.push(endBound);
    manualConditions.push("REPLACE(sm.occurred_at, ' ', 'T') <= ?");
    manualParams.push(endBound);
  }

  if (filter.channel && filter.channel.trim().length > 0) {
    const channel = filter.channel.normalize('NFC').trim();
    saleConditions.push('sl.channel = ?');
    saleParams.push(channel);
    manualConditions.push('sm.channel = ?');
    manualParams.push(channel);
  }

  const [saleResult, manualResult] = await db.batch([
    db
      .prepare(
        `SELECT
           COALESCE(sl.order_date, ib.imported_at) AS occurred_at,
           sl.channel,
           sl.product_id,
           sl.stock_sku_id,
           sl.seller_sku_raw,
           sl.product_name_raw,
           sl.net_quantity,
           sl.unit_cost_snapshot,
           p.product_code AS catalog_product_code,
           p.pattern AS catalog_pattern,
           p.name AS catalog_product_name,
           p.unit_cost AS catalog_unit_cost,
           p.sale_price AS catalog_sale_price
         FROM sale_lines sl
         JOIN import_batches ib ON ib.id = sl.last_batch_id
         LEFT JOIN products p ON p.id = sl.product_id
         WHERE ${saleConditions.join(' AND ')}`,
      )
      .bind(...saleParams),
    db
      .prepare(
        `SELECT
           sm.occurred_at,
           COALESCE(sm.channel, 'Facebook') AS channel,
           sm.quantity,
           p.id AS product_id,
           p.product_code,
           p.pattern,
           p.name AS product_name,
           p.unit_cost,
           p.sale_price
         FROM stock_movements sm
         JOIN stock_skus ss ON ss.id = sm.stock_sku_id
         JOIN products p ON p.id = ss.product_id
         WHERE ${manualConditions.join(' AND ')}`,
      )
      .bind(...manualParams),
  ]);

  const saleRows = parseRows(
    MarketplaceDashboardRowSchema,
    saleResult?.results ?? [],
  );
  const manualRows = parseRows(
    ManualSaleDashboardRowSchema,
    manualResult?.results ?? [],
  );

  let netUnitsSold = 0;
  let totalCogs = 0;
  let totalEstimatedRevenue = 0;
  let unresolvedCostLines = 0;

  const periodBuckets = new Map<string, DashboardTimeSeriesRow>();
  const productBuckets = new Map<string, DashboardProductRow>();
  const channelBuckets = new Map<string, DashboardChannelRow>();

  for (const row of saleRows) {
    const units = row.net_quantity;
    const effectiveCost = row.unit_cost_snapshot ?? row.catalog_unit_cost;
    const lineCogs = effectiveCost !== null ? units * effectiveCost : 0;
    const lineRevenue =
      row.catalog_sale_price !== null ? units * row.catalog_sale_price : 0;
    const isUnresolvedCost = effectiveCost === null;

    netUnitsSold += units;
    totalCogs += lineCogs;
    totalEstimatedRevenue += lineRevenue;
    if (isUnresolvedCost) unresolvedCostLines += 1;

    const bucketKey = getPeriodBucketKey(row.occurred_at, granularity);
    if (bucketKey.length > 0) {
      const periodBucket = getOrCreatePeriodBucket(
        periodBuckets,
        bucketKey,
        granularity,
      );
      periodBucket.net_units_sold += units;
      periodBucket.cogs += lineCogs;
      periodBucket.estimated_revenue += lineRevenue;
      if (isUnresolvedCost) periodBucket.unresolved_cost_lines += 1;
    }

    const productKey =
      row.product_id !== null
        ? `id:${row.product_id}`
        : `unresolved:${normalizeMatchKey(row.seller_sku_raw) || normalizeMatchKey(row.product_name_raw) || DEFAULT_PATTERN}`;
    const pattern = row.catalog_pattern ?? DEFAULT_PATTERN;
    const productCode = row.catalog_product_code;
    const productBucket = getOrCreateProductBucket(productBuckets, productKey, {
      product_id: row.product_id,
      product_code: productCode,
      pattern,
      product_name:
        row.catalog_product_name ||
        row.product_name_raw ||
        row.seller_sku_raw ||
        (productCode ? `${productCode} ${pattern}` : '(unresolved)'),
    });

    productBucket.net_units_sold += units;
    productBucket.cogs += lineCogs;
    productBucket.estimated_revenue += lineRevenue;
    if (isUnresolvedCost) productBucket.unresolved_cost_lines += 1;

    const channelBucket = getOrCreateChannelBucket(channelBuckets, row.channel);
    channelBucket.net_units_sold += units;
    channelBucket.cogs += lineCogs;
    channelBucket.estimated_revenue += lineRevenue;
    if (isUnresolvedCost) channelBucket.unresolved_cost_lines += 1;
  }

  for (const row of manualRows) {
    const units = row.quantity;
    const lineCogs = row.unit_cost !== null ? units * row.unit_cost : 0;
    const lineRevenue = row.sale_price !== null ? units * row.sale_price : 0;
    const isUnresolvedCost = row.unit_cost === null;

    netUnitsSold += units;
    totalCogs += lineCogs;
    totalEstimatedRevenue += lineRevenue;
    if (isUnresolvedCost) unresolvedCostLines += 1;

    const bucketKey = getPeriodBucketKey(row.occurred_at, granularity);
    if (bucketKey.length > 0) {
      const periodBucket = getOrCreatePeriodBucket(
        periodBuckets,
        bucketKey,
        granularity,
      );
      periodBucket.net_units_sold += units;
      periodBucket.cogs += lineCogs;
      periodBucket.estimated_revenue += lineRevenue;
      if (isUnresolvedCost) periodBucket.unresolved_cost_lines += 1;
    }

    const productBucket = getOrCreateProductBucket(
      productBuckets,
      `id:${row.product_id}`,
      {
        product_id: row.product_id,
        product_code: row.product_code,
        pattern: row.pattern,
        product_name: row.product_name || `${row.product_code} ${row.pattern}`,
      },
    );
    productBucket.net_units_sold += units;
    productBucket.cogs += lineCogs;
    productBucket.estimated_revenue += lineRevenue;
    if (isUnresolvedCost) productBucket.unresolved_cost_lines += 1;

    const channelBucket = getOrCreateChannelBucket(channelBuckets, row.channel);
    channelBucket.net_units_sold += units;
    channelBucket.cogs += lineCogs;
    channelBucket.estimated_revenue += lineRevenue;
    if (isUnresolvedCost) channelBucket.unresolved_cost_lines += 1;
  }

  const byPeriod = Array.from(periodBuckets.values()).sort((a, b) =>
    a.bucket_key.localeCompare(b.bucket_key),
  );

  const byProduct = Array.from(productBuckets.values()).sort((a, b) => {
    if (b.cogs !== a.cogs) return b.cogs - a.cogs;
    if (b.net_units_sold !== a.net_units_sold) {
      return b.net_units_sold - a.net_units_sold;
    }
    const codeA = a.product_code ?? '';
    const codeB = b.product_code ?? '';
    if (codeA !== codeB) return codeA.localeCompare(codeB);
    return a.pattern.localeCompare(b.pattern);
  });

  const byChannel = Array.from(channelBuckets.values()).sort((a, b) =>
    a.channel.localeCompare(b.channel),
  );

  return {
    net_units_sold: netUnitsSold,
    total_cogs: totalCogs,
    total_estimated_revenue: totalEstimatedRevenue,
    unresolved_cost_lines: unresolvedCostLines,
    by_period: byPeriod,
    by_product: byProduct,
    by_channel: byChannel,
  };
}
