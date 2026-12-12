import type { ProductAggregation } from '../core/engine';
import type {
  AttentionIssueType,
  MarketplaceChannel,
  ProductStatus,
  RawSaleLine,
  ResolvedSaleLine,
  SkuAliasMatchType,
  TimeGranularity,
  TimeSeriesPoint,
} from '../core/types';
import type { EngineSummary } from '../core/engine';

// --- Errors ---

export type ApiErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'DUPLICATE_SKU'
  | 'DUPLICATE_OPENING_BALANCE'
  | 'IN_USE'
  | 'CONFLICT'
  | 'INTERNAL_ERROR';

export interface ApiErrorBody {
  code: ApiErrorCode;
  error: string;
  details?: unknown;
}

export interface VersionConflictBody<T = unknown> {
  code: 'VERSION_CONFLICT';
  error: string;
  latest: T;
  updatedByName: string | null;
}

// --- Session & Users ---

export type UserRole = 'owner' | 'staff';
export type UserStatus = 'active' | 'inactive';

export interface AuthUser {
  id: number;
  email: string;
  display_name: string;
  role: UserRole;
  status: UserStatus;
}

export interface UserRecord extends AuthUser {
  created_at: string;
  updated_at: string;
}

// --- Catalog: Products & Stock SKUs ---

export interface ProductRow {
  id: number;
  product_code: string;
  pattern: string;
  name: string;
  unit_cost: number | null;
  sale_price: number | null;
  status: ProductStatus;
  note: string;
  version: number;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
}

export interface StockSkuRow {
  id: number;
  product_id: number;
  color: string;
  sku_code: string;
  sku_code_norm: string;
  is_custom_sku: number;
  image_rel_path: string | null;
  low_stock_threshold: number;
  status: ProductStatus;
  note: string;
  version: number;
  created_by: number | null;
  updated_by: number | null;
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

export interface CreateProductInput {
  product_code: string;
  pattern?: string;
  name?: string;
  unit_cost?: number | null;
  sale_price?: number | null;
  status?: ProductStatus;
  note?: string;
}

export interface CreateProductWithSkusInput {
  product: CreateProductInput;
  colors: string[];
  low_stock_threshold?: number;
}

export interface CreateProductWithSkusResult {
  product: ProductRow;
  skus: StockSkuRow[];
}

export interface UpdateProductInput {
  version: number;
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
  sku_code?: string;
  is_custom_sku?: boolean;
  image_rel_path?: string | null;
  low_stock_threshold?: number;
  status?: ProductStatus;
  note?: string;
}

export interface UpdateStockSkuInput {
  version: number;
  color?: string;
  sku_code?: string;
  is_custom_sku?: boolean;
  image_rel_path?: string | null;
  low_stock_threshold?: number;
  status?: ProductStatus;
  note?: string;
}

export interface UploadStockSkuImageResult {
  sku: StockSkuRow;
  image_rel_path: string;
}

// --- Stock Ledger & Movements ---

export type MovementType = 'ยกมา' | 'รับเข้า' | 'ขาย' | 'ปรับลด';

export interface CurrentStockRow {
  stock_sku_id: number;
  product_id: number;
  product_code: string;
  pattern: string;
  color: string;
  sku_code: string;
  is_custom_sku: number;
  low_stock_threshold: number;
  current_stock: number;
  last_opening_at: string | null;
  image_rel_path: string | null;
  status: ProductStatus;
  note: string;
  version: number;
  product_name: string;
  unit_cost: number | null;
  sale_price: number | null;
  product_status: ProductStatus;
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
  created_by: number | null;
  created_by_name: string | null;
  product_id: number;
  product_code: string;
  pattern: string;
  product_name: string;
  color: string;
  sku_code: string;
  is_custom_sku: number;
  image_rel_path: string | null;
  voided_at: string | null;
  voided_by: number | null;
  voided_by_name: string | null;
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
  created_by: number | null;
  created_by_name: string | null;
  voided_by: number | null;
  voided_by_name: string | null;
  created_at: string;
}

export interface RecordStockMovementInput {
  stock_sku_id: number;
  movement_type: MovementType;
  quantity: number;
  channel?: string | null;
  occurred_at: string;
  note?: string;
}

export interface ListStockMovementsOptions {
  skuId?: number;
  limit?: number;
}

// --- Marketplace Imports & Sale Lines ---

export interface ImportBatchRow {
  id: number;
  batch_key: string;
  source_type: 'xlsx_upload' | 'api_sync';
  channel: string;
  period_label: string;
  filename: string | null;
  affects_stock: number;
  row_count: number;
  created_by: number | null;
  created_by_name?: string | null;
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
  quantity: number;
  returned_qty: number;
  net_quantity: number;
  product_id: number | null;
  stock_sku_id: number | null;
  unit_cost_snapshot: number | null;
  manual_override: number;
  version: number;
  resolved_by: number | null;
  resolved_by_name?: string | null;
  net_revenue: number | null;
  platform_fees: number | null;
  currency: string;
  updated_at: string;
}

export interface AttentionLineRow extends SaleLineRow {
  product_code: string | null;
  pattern: string | null;
  product_name: string | null;
  unit_cost: number | null;
  sale_price: number | null;
  sku_code: string | null;
  color: string | null;
  issues: AttentionIssueType[];
}

export interface ImportIssueCounts {
  unmatched_sku: number;
  missing_cost: number;
}

export interface ImportPayloadInput {
  channel: MarketplaceChannel;
  period_label: string;
  filename?: string | null;
  affects_stock?: boolean;
  source_type?: 'xlsx_upload' | 'api_sync';
  lines: RawSaleLine[];
}

export interface ServerImportPreviewReport {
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

export interface CommitImportResult {
  batchId: number;
  insertedCount: number;
  updatedCount: number;
  unresolvedCount: number;
}

// --- Needs Attention & SKU Aliases ---

export interface SkuAliasRow {
  id: number;
  channel: string | null;
  match_type: SkuAliasMatchType;
  raw_value_norm: string;
  stock_sku_id: number;
  created_by: number | null;
  created_by_name?: string | null;
  created_at: string;
}

export interface UpsertSkuAliasInput {
  channel?: string | null;
  match_type: SkuAliasMatchType;
  raw_value_norm: string;
  stock_sku_id: number;
}

export interface ReResolveResult {
  scannedCount: number;
  skuUpdatedCount: number;
  costSyncedCount: number;
}

export interface ResolveSaleLineInput {
  stock_sku_id: number;
  version: number;
  save_sku_alias?: boolean;
  alias_match_type?: SkuAliasMatchType;
  channel_scope?: string | null;
  seller_sku_raw?: string | null;
  product_name_raw?: string | null;
}

export interface ResolveSaleLineResult {
  line: SaleLineRow;
  savedAlias: SkuAliasRow | null;
  rematch: ReResolveResult;
}

export interface QuickAddSaleLineInput {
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
  save_sku_alias?: boolean;
  alias_match_type?: SkuAliasMatchType;
  channel_scope?: string | null;
  seller_sku_raw?: string | null;
  product_name_raw?: string | null;
}

export interface QuickAddSaleLineResult {
  product: ProductRow;
  stockSku: StockSkuRow;
  createdProduct: boolean;
  createdStockSku: boolean;
  savedAlias: SkuAliasRow | null;
  costSyncedCount: number;
  rematch: ReResolveResult;
}

// --- Dashboard ---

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

// --- JSON Export ---

export interface JsonExportTables {
  users: UserRecord[];
  channels: Array<{ name: string; created_at?: string }>;
  patterns: Array<{ name: string; created_at?: string }>;
  colors: Array<{ name: string; created_at?: string }>;
  products: ProductRow[];
  stock_skus: StockSkuRow[];
  sku_aliases: SkuAliasRow[];
  import_batches: ImportBatchRow[];
  sale_lines: SaleLineRow[];
  stock_movements: StockMovementRow[];
}

export interface JsonExportSnapshot {
  schema_version: number;
  exported_at: string;
  tables: JsonExportTables;
}
