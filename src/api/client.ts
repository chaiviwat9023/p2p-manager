import type { AttentionIssueType } from '../core/types';
import type {
  ApiErrorCode,
  AttentionLineRow,
  AuthUser,
  CommitImportResult,
  CreateProductInput,
  CreateProductWithSkusInput,
  CreateProductWithSkusResult,
  CreateStockSkuInput,
  CurrentStockRow,
  DashboardFilter,
  DashboardSummary,
  ImportBatchRow,
  ImportPayloadInput,
  JsonExportSnapshot,
  ListStockMovementsOptions,
  ProductRow,
  QuickAddSaleLineInput,
  QuickAddSaleLineResult,
  ReResolveResult,
  RecordStockMovementInput,
  ResolveSaleLineInput,
  ResolveSaleLineResult,
  SaleLineRow,
  ServerImportPreviewReport,
  SkuAliasRow,
  StockLedgerEntryRow,
  StockMovementRow,
  StockSkuRow,
  StockSkuWithProduct,
  UpdateProductInput,
  UpdateStockSkuInput,
  UploadStockSkuImageResult,
  UpsertSkuAliasInput,
  UserRecord,
} from './types';

export type * from './types';

const VALID_API_ERROR_CODES: ReadonlySet<string> = new Set<ApiErrorCode>([
  'BAD_REQUEST',
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'VERSION_CONFLICT',
  'DUPLICATE_SKU',
  'DUPLICATE_OPENING_BALANCE',
  'IN_USE',
  'CONFLICT',
  'INTERNAL_ERROR',
]);

function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === 'string' && VALID_API_ERROR_CODES.has(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;

  constructor(options: {
    status: number;
    code: ApiErrorCode;
    message: string;
    details?: unknown;
  }) {
    super(options.message);
    this.name = 'ApiClientError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
  }
}

export class VersionConflictError<T = unknown> extends ApiClientError {
  readonly latest: T;
  readonly updatedByName: string | null;

  constructor(options: {
    latest: T;
    updatedByName: string | null;
    message?: string;
  }) {
    super({
      status: 409,
      code: 'VERSION_CONFLICT',
      message:
        options.message ??
        'Record was modified by another user. Reload latest values and try again.',
    });
    this.name = 'VersionConflictError';
    this.latest = options.latest;
    this.updatedByName = options.updatedByName;
  }
}

export type SessionExpiredReason = 'opaqueredirect' | 'unauthorized';

export class SessionExpiredError extends Error {
  readonly status: number;
  readonly reason: SessionExpiredReason;

  constructor(reason: SessionExpiredReason, status: number) {
    super(
      reason === 'opaqueredirect'
        ? 'Your session has expired. Please reload the page to sign in again.'
        : 'Authentication required. Please reload the page to sign in again.',
    );
    this.name = 'SessionExpiredError';
    this.status = status;
    this.reason = reason;
  }
}

export function isApiClientError(err: unknown): err is ApiClientError {
  return err instanceof ApiClientError;
}

export function isVersionConflictError<T = unknown>(
  err: unknown,
): err is VersionConflictError<T> {
  return err instanceof VersionConflictError;
}

export function isSessionExpiredError(err: unknown): err is SessionExpiredError {
  return err instanceof SessionExpiredError;
}

// --- Session expiry notification bus ---

type SessionExpiredListener = (err: SessionExpiredError) => void;

const sessionExpiredListeners = new Set<SessionExpiredListener>();

export function onSessionExpired(listener: SessionExpiredListener): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

function notifySessionExpired(err: SessionExpiredError): void {
  for (const listener of sessionExpiredListeners) {
    try {
      listener(err);
    } catch {
      // Never let a listener exception swallow SessionExpiredError propagation.
    }
  }
}

// --- Core fetch wrapper ---

function fallbackErrorCodeForStatus(status: number): ApiErrorCode {
  if (status === 400) return 'BAD_REQUEST';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  return 'INTERNAL_ERROR';
}

async function parseErrorResponse(response: Response): Promise<ApiClientError> {
  let raw: unknown = null;
  try {
    raw = await response.json();
  } catch {
    // Non-JSON error response (e.g. Cloudflare edge error page)
  }

  if (isRecord(raw)) {
    const code = isApiErrorCode(raw.code)
      ? raw.code
      : fallbackErrorCodeForStatus(response.status);
    const message =
      typeof raw.error === 'string' && raw.error.trim().length > 0
        ? raw.error
        : `Request failed with status ${response.status}.`;

    if (response.status === 409 && code === 'VERSION_CONFLICT') {
      const updatedByName =
        typeof raw.updatedByName === 'string' ? raw.updatedByName : null;
      return new VersionConflictError({
        latest: raw.latest,
        updatedByName,
        message,
      });
    }

    return new ApiClientError({
      status: response.status,
      code,
      message,
      details: raw.details,
    });
  }

  return new ApiClientError({
    status: response.status,
    code: fallbackErrorCodeForStatus(response.status),
    message: `Request failed with status ${response.status}.`,
  });
}

export async function apiRequest<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  const isFormData =
    typeof FormData !== 'undefined' && init.body instanceof FormData;
  if (init.body !== undefined && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  const response = await fetch(url, {
    ...init,
    headers,
    redirect: 'manual',
    credentials: 'same-origin',
  });

  // Cloudflare Access intercepts expired cookies with a cross-origin 302 redirect,
  // which fetch(redirect: 'manual') surfaces as response.type === 'opaqueredirect' (status 0).
  if (response.type === 'opaqueredirect') {
    const err = new SessionExpiredError('opaqueredirect', response.status);
    notifySessionExpired(err);
    throw err;
  }

  if (response.status === 401) {
    const err = new SessionExpiredError('unauthorized', 401);
    notifySessionExpired(err);
    throw err;
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

function jsonBody(payload: unknown): string {
  return JSON.stringify(payload);
}

// --- Session & Users ---

export async function getMe(): Promise<AuthUser> {
  const data = await apiRequest<{ user: AuthUser }>('/api/me');
  return data.user;
}

export async function listUsers(): Promise<UserRecord[]> {
  const data = await apiRequest<{ users: UserRecord[] }>('/api/users');
  return data.users;
}

// --- Reference Data ---

export async function listChannels(): Promise<string[]> {
  const data = await apiRequest<{ channels: string[] }>(
    '/api/reference/channels',
  );
  return data.channels;
}

export async function createChannel(name: string): Promise<string> {
  const data = await apiRequest<{ name: string }>('/api/reference/channels', {
    method: 'POST',
    body: jsonBody({ name }),
  });
  return data.name;
}

export async function deleteChannel(name: string): Promise<void> {
  await apiRequest<{ deleted: string }>(
    `/api/reference/channels/${encodeURIComponent(name)}`,
    { method: 'DELETE' },
  );
}

export async function listPatterns(): Promise<string[]> {
  const data = await apiRequest<{ patterns: string[] }>(
    '/api/reference/patterns',
  );
  return data.patterns;
}

export async function createPattern(name: string): Promise<string> {
  const data = await apiRequest<{ name: string }>('/api/reference/patterns', {
    method: 'POST',
    body: jsonBody({ name }),
  });
  return data.name;
}

export async function deletePattern(name: string): Promise<void> {
  await apiRequest<{ deleted: string }>(
    `/api/reference/patterns/${encodeURIComponent(name)}`,
    { method: 'DELETE' },
  );
}

export async function listColors(): Promise<string[]> {
  const data = await apiRequest<{ colors: string[] }>('/api/reference/colors');
  return data.colors;
}

export async function createColor(name: string): Promise<string> {
  const data = await apiRequest<{ name: string }>('/api/reference/colors', {
    method: 'POST',
    body: jsonBody({ name }),
  });
  return data.name;
}

export async function deleteColor(name: string): Promise<void> {
  await apiRequest<{ deleted: string }>(
    `/api/reference/colors/${encodeURIComponent(name)}`,
    { method: 'DELETE' },
  );
}

// --- Catalog: Products ---

export async function listProducts(includeInactive = true): Promise<ProductRow[]> {
  const query = includeInactive ? '' : '?includeInactive=false';
  const data = await apiRequest<{ products: ProductRow[] }>(
    `/api/products${query}`,
  );
  return data.products;
}

export async function createProduct(
  input: CreateProductInput,
): Promise<ProductRow> {
  const data = await apiRequest<{ product: ProductRow }>('/api/products', {
    method: 'POST',
    body: jsonBody(input),
  });
  return data.product;
}

export async function createProductWithSkus(
  input: CreateProductWithSkusInput,
): Promise<CreateProductWithSkusResult> {
  return apiRequest<CreateProductWithSkusResult>('/api/products/with-skus', {
    method: 'POST',
    body: jsonBody(input),
  });
}

export async function updateProduct(
  id: number,
  patch: UpdateProductInput,
): Promise<ProductRow> {
  const data = await apiRequest<{ product: ProductRow }>(
    `/api/products/${id}`,
    {
      method: 'PATCH',
      body: jsonBody(patch),
    },
  );
  return data.product;
}

export async function deleteProduct(id: number): Promise<void> {
  await apiRequest<{ deleted: number }>(`/api/products/${id}`, {
    method: 'DELETE',
  });
}

// --- Catalog: Stock SKUs & Images ---

export async function listStockSkus(
  productId?: number,
): Promise<StockSkuWithProduct[]> {
  const query =
    productId !== undefined
      ? `?productId=${encodeURIComponent(String(productId))}`
      : '';
  const data = await apiRequest<{ skus: StockSkuWithProduct[] }>(
    `/api/stock-skus${query}`,
  );
  return data.skus;
}

export async function createStockSku(
  input: CreateStockSkuInput,
): Promise<StockSkuRow> {
  const data = await apiRequest<{ sku: StockSkuRow }>('/api/stock-skus', {
    method: 'POST',
    body: jsonBody(input),
  });
  return data.sku;
}

export async function updateStockSku(
  id: number,
  patch: UpdateStockSkuInput,
): Promise<StockSkuRow> {
  const data = await apiRequest<{ sku: StockSkuRow }>(
    `/api/stock-skus/${id}`,
    {
      method: 'PATCH',
      body: jsonBody(patch),
    },
  );
  return data.sku;
}

export async function deleteStockSku(id: number): Promise<void> {
  await apiRequest<{ deleted: number }>(`/api/stock-skus/${id}`, {
    method: 'DELETE',
  });
}

export async function uploadStockSkuImageFile(
  skuId: number,
  file: Blob,
  version: number,
  filename = 'image.webp',
): Promise<UploadStockSkuImageResult> {
  const formData = new FormData();
  formData.append('file', file, filename);
  formData.append('version', String(version));

  return apiRequest<UploadStockSkuImageResult>(
    `/api/stock-skus/${skuId}/image`,
    {
      method: 'POST',
      body: formData,
    },
  );
}

export async function deleteStockSkuImage(
  skuId: number,
  version: number,
): Promise<StockSkuRow> {
  const data = await apiRequest<{ sku: StockSkuRow }>(
    `/api/stock-skus/${skuId}/image?version=${encodeURIComponent(String(version))}`,
    { method: 'DELETE' },
  );
  return data.sku;
}

// --- Stock Ledger ---

export async function listCurrentStock(): Promise<CurrentStockRow[]> {
  const data = await apiRequest<{ items: CurrentStockRow[] }>(
    '/api/stock/current',
  );
  return data.items;
}

export async function listStockMovements(
  options: ListStockMovementsOptions = {},
): Promise<StockLedgerEntryRow[]> {
  const params = new URLSearchParams();
  if (options.skuId !== undefined) {
    params.set('skuId', String(options.skuId));
  }
  if (options.limit !== undefined) {
    params.set('limit', String(options.limit));
  }
  const query = params.toString();
  const data = await apiRequest<{ movements: StockLedgerEntryRow[] }>(
    `/api/stock/movements${query ? `?${query}` : ''}`,
  );
  return data.movements;
}

export async function recordStockMovement(
  input: RecordStockMovementInput,
): Promise<StockMovementRow> {
  const data = await apiRequest<{ movement: StockMovementRow }>(
    '/api/stock/movements',
    {
      method: 'POST',
      body: jsonBody(input),
    },
  );
  return data.movement;
}

export async function voidStockMovement(
  id: number,
  voidReason = '',
): Promise<StockMovementRow> {
  const data = await apiRequest<{ movement: StockMovementRow }>(
    `/api/stock/movements/${id}/void`,
    {
      method: 'POST',
      body: jsonBody({ void_reason: voidReason }),
    },
  );
  return data.movement;
}

// --- Marketplace Imports ---

export async function previewImportApi(
  input: ImportPayloadInput,
): Promise<ServerImportPreviewReport> {
  return apiRequest<ServerImportPreviewReport>('/api/imports/preview', {
    method: 'POST',
    body: jsonBody(input),
  });
}

export async function commitImportApi(
  input: ImportPayloadInput,
): Promise<CommitImportResult> {
  return apiRequest<CommitImportResult>('/api/imports', {
    method: 'POST',
    body: jsonBody(input),
  });
}

export async function listImportBatches(): Promise<ImportBatchRow[]> {
  const data = await apiRequest<{ batches: ImportBatchRow[] }>(
    '/api/imports/batches',
  );
  return data.batches;
}

export async function listSaleLinesByBatch(
  batchId: number,
): Promise<SaleLineRow[]> {
  const data = await apiRequest<{ lines: SaleLineRow[] }>(
    `/api/imports/batches/${batchId}/lines`,
  );
  return data.lines;
}

export async function updateImportBatchAffectsStock(
  batchId: number,
  affectsStock: boolean,
): Promise<ImportBatchRow> {
  const data = await apiRequest<{ batch: ImportBatchRow }>(
    `/api/imports/batches/${batchId}`,
    {
      method: 'PATCH',
      body: jsonBody({ affects_stock: affectsStock }),
    },
  );
  return data.batch;
}

export async function deleteImportBatch(batchId: number): Promise<void> {
  await apiRequest<{ deleted: number }>(`/api/imports/batches/${batchId}`, {
    method: 'DELETE',
  });
}

// --- Needs Attention & SKU Aliases ---

export async function listNeedsAttention(
  filter?: AttentionIssueType,
): Promise<AttentionLineRow[]> {
  const query = filter ? `?filter=${encodeURIComponent(filter)}` : '';
  const data = await apiRequest<{ lines: AttentionLineRow[] }>(
    `/api/attention${query}`,
  );
  return data.lines;
}

export async function resolveAttentionLine(
  saleLineId: number,
  input: ResolveSaleLineInput,
): Promise<ResolveSaleLineResult> {
  return apiRequest<ResolveSaleLineResult>(
    `/api/attention/${saleLineId}/resolve`,
    {
      method: 'POST',
      body: jsonBody(input),
    },
  );
}

export async function quickAddAttentionLine(
  saleLineId: number,
  input: QuickAddSaleLineInput,
): Promise<QuickAddSaleLineResult> {
  return apiRequest<QuickAddSaleLineResult>(
    `/api/attention/${saleLineId}/quick-add`,
    {
      method: 'POST',
      body: jsonBody(input),
    },
  );
}

export async function reResolveAttentionLines(): Promise<ReResolveResult> {
  return apiRequest<ReResolveResult>('/api/attention/re-resolve', {
    method: 'POST',
  });
}

export async function listSkuAliases(): Promise<SkuAliasRow[]> {
  const data = await apiRequest<{ aliases: SkuAliasRow[] }>('/api/aliases');
  return data.aliases;
}

export async function upsertSkuAlias(
  input: UpsertSkuAliasInput,
): Promise<SkuAliasRow> {
  const data = await apiRequest<{ alias: SkuAliasRow }>('/api/aliases', {
    method: 'POST',
    body: jsonBody(input),
  });
  return data.alias;
}

export async function deleteSkuAlias(id: number): Promise<void> {
  await apiRequest<{ deleted: number }>(`/api/aliases/${id}`, {
    method: 'DELETE',
  });
}

// --- Dashboard & Export ---

export async function getDashboardSummary(
  filter: DashboardFilter = {},
): Promise<DashboardSummary> {
  const params = new URLSearchParams();
  if (filter.startDate && filter.startDate.trim().length > 0) {
    params.set('startDate', filter.startDate.trim());
  }
  if (filter.endDate && filter.endDate.trim().length > 0) {
    params.set('endDate', filter.endDate.trim());
  }
  if (filter.channel && filter.channel.trim().length > 0) {
    params.set('channel', filter.channel.trim());
  }
  if (filter.granularity) {
    params.set('granularity', filter.granularity);
  }
  const query = params.toString();
  return apiRequest<DashboardSummary>(
    `/api/dashboard${query ? `?${query}` : ''}`,
  );
}

export async function exportJsonSnapshot(): Promise<JsonExportSnapshot> {
  return apiRequest<JsonExportSnapshot>('/api/export/json');
}

export const apiClient = {
  getMe,
  listUsers,
  listChannels,
  createChannel,
  deleteChannel,
  listPatterns,
  createPattern,
  deletePattern,
  listColors,
  createColor,
  deleteColor,
  listProducts,
  createProduct,
  createProductWithSkus,
  updateProduct,
  deleteProduct,
  listStockSkus,
  createStockSku,
  updateStockSku,
  deleteStockSku,
  uploadStockSkuImageFile,
  deleteStockSkuImage,
  listCurrentStock,
  listStockMovements,
  recordStockMovement,
  voidStockMovement,
  previewImportApi,
  commitImportApi,
  listImportBatches,
  listSaleLinesByBatch,
  updateImportBatchAffectsStock,
  deleteImportBatch,
  listNeedsAttention,
  resolveAttentionLine,
  quickAddAttentionLine,
  reResolveAttentionLines,
  listSkuAliases,
  upsertSkuAlias,
  deleteSkuAlias,
  getDashboardSummary,
  exportJsonSnapshot,
};
