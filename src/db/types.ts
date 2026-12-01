import type { AttentionIssueType } from '../core/types';

export type ProductStatus = 'active' | 'inactive';

export type MovementType =
  | 'ยกมา'
  | 'ผลิต'
  | 'ขาย'
  | 'คืน'
  | 'ปรับเพิ่ม'
  | 'ปรับลด';

export type ImportSourceType = 'xlsx_upload' | 'api_sync';

export type SkuAliasMatchType = 'seller_sku' | 'product_name';

export interface ChannelRow {
  name: string;
}

export interface PatternRow {
  name: string;
  created_at: string;
}

export interface ColorRow {
  name: string;
  created_at: string;
}

export interface ProductRow {
  id: number;
  product_code: string;
  pattern: string;
  name: string;
  unit_cost: number | null;
  sale_price: number | null;
  status: ProductStatus;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface StockSkuRow {
  id: number;
  product_id: number;
  color: string;
  image_rel_path: string | null;
  low_stock_threshold: number;
  status: ProductStatus;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface StockSkuWithProduct extends StockSkuRow {
  product_code: string;
  pattern: string;
  product_name: string;
  unit_cost: number | null;
  sale_price: number | null;
  product_status: ProductStatus;
}

export interface SkuAliasRow {
  id: number;
  channel: string | null;
  match_type: SkuAliasMatchType;
  raw_value_norm: string;
  product_id: number;
  created_at: string;
}

export interface ColorAliasRow {
  id: number;
  raw_variation_norm: string;
  color: string;
  created_at: string;
}

export interface ImportBatchRow {
  id: number;
  source_type: ImportSourceType;
  channel: string;
  period_label: string;
  filename: string | null;
  affects_stock: number;
  row_count: number;
  imported_at: string;
}

export interface SaleLineRow {
  id: number;
  created_batch_id: number;
  last_batch_id: number;
  channel: string;
  order_id: string;
  line_key: string;
  external_line_id: string | null;
  order_date: string | null;
  order_status_raw: string;
  is_cancelled: number;
  seller_sku_raw: string | null;
  product_name_raw: string;
  variation_raw: string | null;
  parsed_code: string | null;
  parsed_pattern: string;
  quantity: number;
  returned_qty: number;
  net_quantity: number;
  product_id: number | null;
  stock_sku_id: number | null;
  unit_cost_snapshot: number | null;
  manual_product_override: number;
  manual_color_override: number;
  net_revenue: number | null;
  platform_fees: number | null;
  currency: string;
  updated_at: string;
}

export interface StockMovementRow {
  id: number;
  stock_sku_id: number;
  movement_type: MovementType;
  quantity: number;
  sign: 1 | -1;
  channel: string | null;
  occurred_at: string;
  note: string;
  voided_at: string | null;
  void_reason: string | null;
  created_at: string;
}

export interface StockLedgerEntryRow {
  source_type: 'manual' | 'marketplace';
  source_id: number;
  stock_sku_id: number;
  movement_type: MovementType;
  channel: string | null;
  signed_qty: number;
  occurred_at: string;
  note: string;
  product_id: number;
  product_code: string;
  pattern: string;
  product_name: string;
  color: string;
  image_rel_path: string | null;
  voided_at: string | null;
}

export interface CurrentStockRow {
  stock_sku_id: number;
  product_id: number;
  product_code: string;
  pattern: string;
  color: string;
  low_stock_threshold: number;
  current_stock: number;
  last_opening_at: string | null;
  image_rel_path: string | null;
  status: ProductStatus;
  note: string;
  product_name: string;
  unit_cost: number | null;
  sale_price: number | null;
  product_status: ProductStatus;
}

export interface UnallocatedColorWarning {
  product_id: number;
  product_code: string;
  pattern: string;
  product_name: string;
  line_count: number;
  unallocated_units: number;
}

export interface AttentionLineRow extends SaleLineRow {
  product_code: string | null;
  pattern: string | null;
  product_name: string | null;
  unit_cost: number | null;
  sale_price: number | null;
  issues: AttentionIssueType[];
}

export interface DashboardProductRow {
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

export interface DashboardChannelRow {
  channel: string;
  net_units_sold: number;
  cogs: number;
  estimated_revenue: number;
  unresolved_cost_lines: number;
  unmatched_color_units: number;
}

export interface DashboardSummary {
  net_units_sold: number;
  total_cogs: number;
  total_estimated_revenue: number;
  unresolved_cost_lines: number;
  unmatched_color_units: number;
  by_product: DashboardProductRow[];
  by_channel: DashboardChannelRow[];
}

export interface DashboardFilter {
  startDate?: string;
  endDate?: string;
  channel?: string;
}

export interface ImportSaleLineInput {
  order_id: string;
  line_key: string;
  external_line_id?: string | null;
  order_date: string | null;
  order_status_raw: string;
  is_cancelled: number | boolean;
  seller_sku_raw: string | null;
  product_name_raw: string;
  variation_raw: string | null;
  parsed_code: string | null;
  parsed_pattern: string;
  quantity: number;
  returned_qty: number;
  net_quantity: number;
  product_id: number | null;
  stock_sku_id: number | null;
  unit_cost_snapshot: number | null;
  manual_product_override?: number | boolean;
  manual_color_override?: number | boolean;
  net_revenue?: number | null;
  platform_fees?: number | null;
  currency?: string;
}

export interface ImportBatchInput {
  source_type?: ImportSourceType;
  channel: string;
  period_label: string;
  filename?: string | null;
  affects_stock: number | boolean;
  imported_at?: string | null;
  lines: ImportSaleLineInput[];
}

export interface DbExecuteResult {
  rows_affected: number;
  last_insert_rowid: number;
}

export interface ImportBatchResult {
  batch_id: number;
  row_count: number;
  inserted_count: number;
  updated_count: number;
}

export interface BackupManifest {
  schema_version: number;
  exported_at: string;
}

export interface BackupResult {
  dest_zip_path: string;
  manifest: BackupManifest;
  image_count: number;
}

export interface RestoreResult {
  manifest: BackupManifest;
  restored_image_count: number;
}

export interface CreateProductInput {
  product_code: string;
  pattern?: string;
  name?: string;
  unit_cost?: number | null;
  sale_price?: number | null;
  status?: ProductStatus;
  note?: string;
}

export interface UpdateProductInput {
  product_code?: string;
  pattern?: string;
  name?: string;
  unit_cost?: number | null;
  sale_price?: number | null;
  status?: ProductStatus;
  note?: string;
}

export interface CreateStockSkuInput {
  product_id: number;
  color: string;
  image_rel_path?: string | null;
  low_stock_threshold?: number;
  status?: ProductStatus;
  note?: string;
}

export interface UpdateStockSkuInput {
  color?: string;
  image_rel_path?: string | null;
  low_stock_threshold?: number;
  status?: ProductStatus;
  note?: string;
}

export interface RecordStockMovementInput {
  stock_sku_id: number;
  movement_type: MovementType;
  quantity: number;
  channel?: string | null;
  occurred_at: string;
  note?: string;
}
