export type MarketplaceChannel = 'Shopee' | 'TikTok';

export type AttentionIssueType =
  | 'no_product_code'
  | 'missing_product_or_cost'
  | 'unmatched_color';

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
  status: 'active' | 'inactive';
}

export interface StockSkuEntry {
  id: number;
  product_id: number;
  color: string;
  status: 'active' | 'inactive';
}

export interface SkuAliasRule {
  id?: number;
  channel: string | null;
  match_type: 'seller_sku' | 'product_name';
  raw_value_norm: string;
  product_id: number;
}

export interface ColorAliasRule {
  raw_variation_norm: string;
  color: string;
}

export interface ResolvedSaleLine extends RawSaleLine {
  is_cancelled: boolean;
  parsed_code: string | null;
  parsed_pattern: string;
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
