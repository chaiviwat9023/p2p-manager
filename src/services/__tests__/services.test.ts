import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  SessionExpiredError,
  VersionConflictError,
  getMe,
  onSessionExpired,
  recordStockMovement,
  updateProduct,
} from '../../api/client';
import {
  MAX_IMPORT_LINES,
  assignLineToStockSku,
  commitMarketplaceImport,
  exportJsonBackup,
  previewMarketplaceImport,
  quickAddProductSkuAndResolve,
  readXlsxFile,
  removeStockSkuImage,
  resizeImageForUpload,
  resolveImageUrl,
  rollbackImportBatch,
  updateProductCostAndResolve,
  uploadStockSkuImage,
} from '../index';

const SHOPEE_HEADERS = [
  'หมายเลขคำสั่งซื้อ',
  'สถานะการสั่งซื้อ',
  'วันที่ทำการสั่งซื้อ',
  'ชื่อสินค้า',
  'เลขอ้างอิง SKU (SKU Reference No.)',
  'ชื่อตัวเลือก',
  'จำนวน',
  'จำนวนที่ส่งคืน',
  'ชื่อผู้รับ', // Buyer PII column — must be stripped client-side!
  'หมายเลขโทรศัพท์', // Buyer PII column — must be stripped client-side!
];

async function buildWorkbookBytes(
  sheetName: string,
  rows: unknown[][],
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  for (const row of rows) {
    ws.addRow(row);
  }
  const raw = await wb.xlsx.writeBuffer();
  return new Uint8Array(raw);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Cloud API client & services unit tests', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    delete (globalThis as unknown as { createImageBitmap?: unknown })
      .createImageBitmap;
  });

  describe('src/api/client.ts', () => {
    it('detects opaqueredirect, invokes onSessionExpired listeners, and throws SessionExpiredError', async () => {
      const listener = vi.fn();
      const unsubscribe = onSessionExpired(listener);

      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.redirect).toBe('manual');
        expect(init?.credentials).toBe('same-origin');
        return {
          type: 'opaqueredirect',
          status: 0,
          ok: false,
        } as unknown as Response;
      });
      globalThis.fetch = fetchMock as typeof fetch;

      try {
        await expect(getMe()).rejects.toBeInstanceOf(SessionExpiredError);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener.mock.calls[0]?.[0]).toMatchObject({
          reason: 'opaqueredirect',
          status: 0,
        });
      } finally {
        unsubscribe();
      }
    });

    it('detects 401 Unauthorized, invokes onSessionExpired listeners, and throws SessionExpiredError', async () => {
      const listener = vi.fn();
      const unsubscribe = onSessionExpired(listener);

      globalThis.fetch = vi.fn(async () =>
        jsonResponse({ code: 'UNAUTHORIZED', error: 'Expired JWT' }, 401),
      ) as typeof fetch;

      try {
        await expect(getMe()).rejects.toMatchObject({
          name: 'SessionExpiredError',
          reason: 'unauthorized',
          status: 401,
        });
        expect(listener).toHaveBeenCalledTimes(1);
      } finally {
        unsubscribe();
      }
    });

    it('parses 409 VERSION_CONFLICT into VersionConflictError with latest and updatedByName', async () => {
      const latestProduct = {
        id: 1,
        product_code: '3941',
        pattern: 'ช้าง',
        name: 'กางเกงช้าง',
        unit_cost: 95,
        sale_price: 220,
        status: 'active',
        note: '',
        version: 4,
        created_by: 1,
        updated_by: 2,
        created_at: '2026-05-01T00:00:00Z',
        updated_at: '2026-05-02T00:00:00Z',
      };

      globalThis.fetch = vi.fn(async () =>
        jsonResponse(
          {
            code: 'VERSION_CONFLICT',
            error: 'Stale version',
            latest: latestProduct,
            updatedByName: 'Somchai',
          },
          409,
        ),
      ) as typeof fetch;

      let caught: unknown;
      try {
        await updateProduct(1, { version: 3, sale_price: 250 });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(VersionConflictError);
      const conflictErr = caught as VersionConflictError<typeof latestProduct>;
      expect(conflictErr.status).toBe(409);
      expect(conflictErr.code).toBe('VERSION_CONFLICT');
      expect(conflictErr.updatedByName).toBe('Somchai');
      expect(conflictErr.latest).toEqual(latestProduct);
    });

    it('parses 409 DUPLICATE_OPENING_BALANCE into typed ApiClientError', async () => {
      globalThis.fetch = vi.fn(async () =>
        jsonResponse(
          {
            code: 'DUPLICATE_OPENING_BALANCE',
            error: 'Duplicate opening balance on 2026-05-01',
          },
          409,
        ),
      ) as typeof fetch;

      let caught: unknown;
      try {
        await recordStockMovement({
          stock_sku_id: 10,
          movement_type: 'ยกมา',
          quantity: 20,
          occurred_at: '2026-05-01',
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ApiClientError);
      expect((caught as ApiClientError).code).toBe('DUPLICATE_OPENING_BALANCE');
      expect((caught as ApiClientError).status).toBe(409);
    });
  });

  describe('imageService (Canvas WebP + Safari JPEG fallback + R2 API)', () => {
    function setupCanvasMock(toBlobImpl: (type?: string) => Blob) {
      const closeSpy = vi.fn();
      (
        globalThis as unknown as {
          createImageBitmap: (blob: Blob) => Promise<ImageBitmap>;
        }
      ).createImageBitmap = vi.fn(async () => ({
        width: 2048,
        height: 1024,
        close: closeSpy,
      })) as unknown as (blob: Blob) => Promise<ImageBitmap>;

      const drawImageSpy = vi.fn();
      const toBlobCalls: Array<{ type?: string; quality?: number }> = [];
      let createdCanvasWidth = 0;
      let createdCanvasHeight = 0;

      const origCreateElement = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation(((
        tagName: string,
      ) => {
        if (tagName.toLowerCase() === 'canvas') {
          const fakeCanvas = {
            get width() {
              return createdCanvasWidth;
            },
            set width(val: number) {
              createdCanvasWidth = val;
            },
            get height() {
              return createdCanvasHeight;
            },
            set height(val: number) {
              createdCanvasHeight = val;
            },
            getContext: () => ({ drawImage: drawImageSpy }),
            toBlob: (
              cb: BlobCallback,
              type?: string,
              quality?: number,
            ) => {
              toBlobCalls.push({ type, quality });
              cb(toBlobImpl(type));
            },
          };
          return fakeCanvas as unknown as HTMLCanvasElement;
        }
        return origCreateElement(tagName);
      }) as typeof document.createElement);

      return {
        closeSpy,
        drawImageSpy,
        toBlobCalls,
        getDimensions: () => ({
          width: createdCanvasWidth,
          height: createdCanvasHeight,
        }),
      };
    }

    it('resizes longest side to 1024px as WebP and uploads multipart/form-data with version', async () => {
      const canvasMock = setupCanvasMock(
        () => new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46])], { type: 'image/webp' }),
      );

      let capturedUrl = '';
      let capturedMethod = '';
      let capturedFormData: FormData | null = null;

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedMethod = init?.method ?? 'GET';
        capturedFormData = init?.body instanceof FormData ? init.body : null;
        return jsonResponse({
          sku: {
            id: 42,
            product_id: 1,
            color: 'ดำ',
            sku_code: '3941-ช้าง-ดำ',
            sku_code_norm: '3941-ช้าง-ดำ',
            is_custom_sku: 0,
            image_rel_path: 'skus/42/uuid-1.webp',
            low_stock_threshold: 5,
            status: 'active',
            note: '',
            version: 2,
            created_by: 1,
            updated_by: 1,
            created_at: '2026-05-01T00:00:00Z',
            updated_at: '2026-05-01T00:00:00Z',
          },
          image_rel_path: 'skus/42/uuid-1.webp',
        });
      }) as typeof fetch;

      const uploaded = await uploadStockSkuImage(
        42,
        new Blob(['fake'], { type: 'image/png' }),
        1,
      );

      expect(canvasMock.getDimensions()).toEqual({ width: 1024, height: 512 });
      expect(canvasMock.toBlobCalls).toEqual([{ type: 'image/webp', quality: 0.85 }]);
      expect(canvasMock.closeSpy).toHaveBeenCalledTimes(1);
      expect(capturedUrl).toBe('/api/stock-skus/42/image');
      expect(capturedMethod).toBe('POST');
      expect(capturedFormData).not.toBeNull();
      expect(capturedFormData!.get('version')).toBe('1');
      expect(capturedFormData!.get('file')).toBeInstanceOf(File);
      expect((capturedFormData!.get('file') as File).name).toBe('sku-42.webp');
      expect(uploaded.relPath).toBe('skus/42/uuid-1.webp');
      expect(uploaded.stockSku.version).toBe(2);
    });

    it('falls back to image/jpeg (0.85) when Safari canvas.toBlob produces image/png for WebP', async () => {
      const canvasMock = setupCanvasMock((type) => {
        if (type === 'image/webp') {
          // Simulate iOS Safari returning image/png when image/webp encoding is unsupported
          return new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], {
            type: 'image/png',
          });
        }
        return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], {
          type: 'image/jpeg',
        });
      });

      const encoded = await resizeImageForUpload(
        new Blob(['safari-photo'], { type: 'image/jpeg' }),
      );

      expect(canvasMock.toBlobCalls).toEqual([
        { type: 'image/webp', quality: 0.85 },
        { type: 'image/jpeg', quality: 0.85 },
      ]);
      expect(encoded.contentType).toBe('image/jpeg');
      expect(encoded.ext).toBe('jpg');
      expect(encoded.blob.type).toBe('image/jpeg');
    });

    it('deletes SKU image via DELETE /api/stock-skus/:id/image?version=<n> and resolves /api/images URLs', async () => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({
          sku: {
            id: 42,
            product_id: 1,
            color: 'ดำ',
            sku_code: '3941-ช้าง-ดำ',
            sku_code_norm: '3941-ช้าง-ดำ',
            is_custom_sku: 0,
            image_rel_path: null,
            low_stock_threshold: 5,
            status: 'active',
            note: '',
            version: 3,
            created_by: 1,
            updated_by: 1,
            created_at: '2026-05-01T00:00:00Z',
            updated_at: '2026-05-01T00:00:00Z',
          },
        }),
      );
      globalThis.fetch = fetchMock as typeof fetch;

      const updated = await removeStockSkuImage(42, 2);
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/stock-skus/42/image?version=2',
        expect.objectContaining({ method: 'DELETE' }),
      );
      expect(updated.image_rel_path).toBeNull();

      expect(resolveImageUrl('skus/42/abc.webp')).toBe('/api/images/skus/42/abc.webp');
      expect(resolveImageUrl('/skus/42/abc.jpg')).toBe('/api/images/skus/42/abc.jpg');
      expect(resolveImageUrl(null)).toBeNull();
      expect(resolveImageUrl('   ')).toBeNull();
    });
  });

  describe('importService (Zero-PII client parse + 2,500-line cap + API commit/rollback)', () => {
    it('strips buyer PII locally and posts only whitelisted RawSaleLine[] to preview & commit endpoints', async () => {
      const bytes = await buildWorkbookBytes('orders', [
        SHOPEE_HEADERS,
        [
          'SP-1001',
          'สำเร็จแล้ว',
          '2026-05-05 10:00',
          'กางเกงช้าง',
          '3941-ช้าง-ดำ',
          'ดำ',
          2,
          0,
          'สมชาย ใจดี', // PII
          '081-234-5678', // PII
        ],
      ]);

      const requests: Array<{ url: string; method: string; body: unknown }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const body =
          typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        requests.push({ url, method, body });

        if (url === '/api/imports/preview') {
          return jsonResponse({
            channel: 'Shopee',
            periodLabel: '2026-05',
            filename: 'shopee.xlsx',
            affectsStock: true,
            totalRows: 1,
            cancelledRows: 0,
            activeRows: 1,
            resolvedLines: [],
            summary: {
              total_lines: 1,
              active_lines: 1,
              cancelled_lines: 0,
              net_units_sold: 2,
              total_cogs: 160,
              total_estimated_revenue: 398,
              unresolved_sku_lines: 0,
              missing_cost_lines: 0,
            },
            issueCounts: { unmatched_sku: 0, missing_cost: 0 },
          });
        }
        if (url === '/api/imports') {
          return jsonResponse(
            {
              batchId: 99,
              insertedCount: 1,
              updatedCount: 0,
              unresolvedCount: 0,
            },
            201,
          );
        }
        if (url === '/api/imports/batches/99' && method === 'DELETE') {
          return jsonResponse({ deleted: 99 });
        }
        return jsonResponse({ error: 'unexpected' }, 500);
      }) as typeof fetch;

      const preview = await previewMarketplaceImport({
        channel: 'Shopee',
        buffer: bytes,
        filename: 'shopee.xlsx',
        periodLabel: '2026-05',
        affectsStock: true,
      });

      expect(preview.totalRows).toBe(1);
      expect(preview.rawLines).toHaveLength(1);
      const previewPayloadText = JSON.stringify(requests[0]?.body);
      expect(previewPayloadText).not.toContain('สมชาย');
      expect(previewPayloadText).not.toContain('081-234-5678');

      const commitRes = await commitMarketplaceImport(preview);
      expect(commitRes).toEqual({
        batchId: 99,
        insertedCount: 1,
        updatedCount: 0,
        unresolvedCount: 0,
      });

      await rollbackImportBatch(99);
      expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
        'POST /api/imports/preview',
        'POST /api/imports',
        'DELETE /api/imports/batches/99',
      ]);
    });

    it('rejects files exceeding MAX_IMPORT_LINES (2,500) before making any network request', async () => {
      const rows: unknown[][] = [SHOPEE_HEADERS];
      for (let i = 1; i <= MAX_IMPORT_LINES + 1; i++) {
        rows.push([
          `SP-${i}`,
          'สำเร็จแล้ว',
          '2026-05-05 10:00',
          'กางเกงช้าง',
          '3941-ช้าง-ดำ',
          'ดำ',
          1,
          0,
          'Buyer',
          '0800000000',
        ]);
      }
      const bytes = await buildWorkbookBytes('orders', rows);

      const fetchSpy = vi.fn();
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      await expect(
        previewMarketplaceImport({
          channel: 'Shopee',
          buffer: bytes,
          filename: 'too-large.xlsx',
          periodLabel: '2026-05',
          affectsStock: true,
        }),
      ).rejects.toThrow(/2,500/);

      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('attentionService & backupService', () => {
    it('delegates attention resolution, quick-add, and product cost update with version', async () => {
      const calls: Array<{ url: string; method: string; body?: unknown }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const body =
          typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        calls.push({ url, method, body });

        if (url === '/api/attention/7/resolve') {
          return jsonResponse({
            line: { id: 7, version: 2 },
            savedAlias: null,
            rematch: { scannedCount: 1, skuUpdatedCount: 0, costSyncedCount: 0 },
          });
        }
        if (url === '/api/attention/8/quick-add') {
          return jsonResponse(
            {
              product: { id: 5 },
              stockSku: { id: 12 },
              createdProduct: true,
              createdStockSku: true,
              savedAlias: null,
              costSyncedCount: 1,
              rematch: { scannedCount: 1, skuUpdatedCount: 1, costSyncedCount: 0 },
            },
            201,
          );
        }
        if (url === '/api/products/5' && method === 'PATCH') {
          return jsonResponse({ product: { id: 5, unit_cost: 90, version: 2 } });
        }
        if (url === '/api/attention/re-resolve') {
          return jsonResponse({
            scannedCount: 2,
            skuUpdatedCount: 0,
            costSyncedCount: 2,
          });
        }
        return jsonResponse({}, 404);
      }) as typeof fetch;

      await assignLineToStockSku({
        lineId: 7,
        stockSkuId: 12,
        version: 1,
        saveSkuAlias: true,
        sellerSkuRaw: 'OLD-SKU',
      });
      await quickAddProductSkuAndResolve({
        lineId: 8,
        product_code: '4001',
        pattern: 'ริ้ว',
        color: 'ขาว',
        unit_cost: 95,
      });
      const costRes = await updateProductCostAndResolve({
        productId: 5,
        version: 1,
        unit_cost: 90,
      });

      expect(costRes.product.unit_cost).toBe(90);
      expect(costRes.rematch.costSyncedCount).toBe(2);
      expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
        'POST /api/attention/7/resolve',
        'POST /api/attention/8/quick-add',
        'PATCH /api/products/5',
        'POST /api/attention/re-resolve',
      ]);
      expect(calls[0]?.body).toMatchObject({
        stock_sku_id: 12,
        version: 1,
        save_sku_alias: true,
      });
      expect(calls[2]?.body).toEqual({ version: 1, unit_cost: 90 });
    });

    it('exports JSON snapshot via GET /api/export/json and reads browser .xlsx File', async () => {
      const snapshot = {
        schema_version: 1,
        exported_at: '2026-05-10T00:00:00.000Z',
        tables: {
          users: [],
          channels: [],
          patterns: [],
          colors: [],
          products: [],
          stock_skus: [],
          sku_aliases: [],
          import_batches: [],
          sale_lines: [],
          stock_movements: [],
        },
      };

      globalThis.fetch = vi.fn(async () => jsonResponse(snapshot)) as typeof fetch;
      const createUrlSpy = vi
        .spyOn(URL, 'createObjectURL')
        .mockReturnValue('blob:mock-export');
      const revokeUrlSpy = vi
        .spyOn(URL, 'revokeObjectURL')
        .mockImplementation(() => {});
      const clickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => {});

      const exported = await exportJsonBackup();
      expect(exported.filename).toMatch(/^p2p-manager-backup-\d{4}-\d{2}-\d{2}\.json$/);
      expect(exported.snapshot.schema_version).toBe(1);
      expect(createUrlSpy).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-export');

      const mockFile = new File([new Uint8Array([10, 20, 30])], 'orders_may.xlsx');
      const read = await readXlsxFile(mockFile);
      expect(read.filename).toBe('orders_may.xlsx');
      expect(Array.from(read.buffer)).toEqual([10, 20, 30]);
    });
  });
});
