export type MarketplaceChannel = 'Shopee' | 'TikTok';

export type ProductStatus = 'active' | 'inactive';

export type SkuAliasMatchType = 'seller_sku' | 'product_name';

export function isMarketplaceChannel(value: string): value is MarketplaceChannel {
  return value === 'Shopee' || value === 'TikTok';
}

export function isSkuAliasMatchType(value: string): value is SkuAliasMatchType {
  return value === 'seller_sku' || value === 'product_name';
}

export type AttentionIssueType = 'unmatched_sku' | 'missing_cost';

export type TimeGranularity = 'day' | 'week' | 'month';

export interface TimeSeriesPoint {
  bucket_key: string;
  label: string;
  net_units_sold: number;
  cogs: number;
  estimated_revenue: number;
  unresolved_cost_lines: number;
}

export interface RawSaleLine {
  channel: MarketplaceChannel;
  order_id: string;
  line_key: string;
  external_line_id: string | null;
  order_date: string | null;
  order_status_raw: string;
  seller_sku_raw: string | null;
  product_name_raw: string;
  variation_raw: string | null;
  quantity: number;
  returned_qty: number;
}

export interface ProductCatalogEntry {
  id: number;
  product_code: string;
  pattern: string;
  name: string;
  unit_cost: number | null;
  sale_price: number | null;
  status: ProductStatus;
}

export interface StockSkuEntry {
  id: number;
  product_id: number;
  color: string;
  sku_code: string;
  status: ProductStatus;
}

export interface SkuAliasRule {
  id?: number;
  channel: string | null;
  match_type: SkuAliasMatchType;
  raw_value_norm: string;
  stock_sku_id: number;
}

export interface ResolvedSaleLine extends RawSaleLine {
  is_cancelled: boolean;
  net_quantity: number;
  product_id: number | null;
  stock_sku_id: number | null;
  unit_cost_snapshot: number | null;
  estimated_revenue: number | null;
  cogs: number | null;
  issues: AttentionIssueType[];
}

export interface CoreParsePreview {
  channel: MarketplaceChannel;
  total_rows: number;
  cancelled_rows: number;
  active_rows: number;
  lines: RawSaleLine[];
  skipped_empty_rows: number;
  warnings: string[];
}
