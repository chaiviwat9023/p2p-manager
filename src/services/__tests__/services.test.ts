import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createProduct,
  createStockSku,
  getDashboardSummary,
  getProductByCodePattern,
  getStockSkuById,
  listCurrentStock,
  listImportBatches,
  listNeedsAttentionLines,
  listSaleLinesByBatch,
  listStockLedger,
  listUnallocatedColorWarnings,
  recordStockMovement,
  updateProduct,
} from '../../db';
import {
  createSqliteTestDbClient,
  type SqliteTestDbClient,
} from '../../db/__tests__/sqliteTestClient';
import {
  assignLineToProduct,
  commitMarketplaceImport,
  exportBackupArchive,
  pickAndExportBackup,
  pickAndRestoreBackup,
  pickXlsxFile,
  previewMarketplaceImport,
  quickAddProductAndResolve,
  removeStockSkuImage,
  resizeImageToWebP,
  resolveImageUrl,
  resolveLineColor,
  restoreBackupArchive,
  rollbackImportBatch,
  uploadStockSkuImage,
} from '../index';

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
  save: vi.fn(),
}));

const fsMocks = vi.hoisted(() => ({
  readFile: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: dialogMocks.open,
  save: dialogMocks.save,
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: fsMocks.readFile,
}));

const SHOPEE_HEADERS = [
  'หมายเลขคำสั่งซื้อ',
  'สถานะการสั่งซื้อ',
  'วันที่ทำการสั่งซื้อ',
  'ชื่อสินค้า',
  'เลขอ้างอิง SKU (SKU Reference No.)',
  'ชื่อตัวเลือก',
  'จำนวน',
  'จำนวนที่ส่งคืน',
];

const TIKTOK_HEADERS = [
  'Order ID',
  'Order Status',
  'Created Time',
  'Product Name',
  'Seller SKU',
  'Variation',
  'Quantity',
  'Sku Quantity of return',
];

const TIKTOK_DESC_ROW = [
  'Platform unique order ID',
  'Order status',
  'Created time',
  'Product title',
  'Seller SKU',
  'Variation',
  'Quantity',
  'Returned quantity',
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

describe('src/services integration (node:sqlite + ExcelJS)', () => {
  let db: SqliteTestDbClient;

  beforeEach(() => {
    db = createSqliteTestDbClient();
    dialogMocks.open.mockReset();
    dialogMocks.save.mockReset();
    fsMocks.readFile.mockReset();
  });

  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__;
    delete (globalThis as unknown as { createImageBitmap?: unknown })
      .createImageBitmap;
  });

  describe('A5: Idempotent Re-import & Manual Override Preservation', () => {
    it('updates cancelled/returned orders in place, keeps COGS & v_current_stock accurate, and preserves manual overrides', async () => {
      const p3941 = await createProduct(
        {
          product_code: '3941',
          pattern: 'ช้าง',
          name: 'กางเกงช้าง',
          unit_cost: 80,
          sale_price: 199,
        },
        db,
      );
      const p3734 = await createProduct(
        {
          product_code: '3734',
          pattern: 'ดอก',
          name: 'กางเกงดอก',
          unit_cost: 120,
          sale_price: 259,
        },
        db,
      );
      const sku3941Black = await createStockSku(
        { product_id: p3941.id, color: 'ดำ' },
        db,
      );
      const sku3734Red = await createStockSku(
        { product_id: p3734.id, color: 'แดง' },
        db,
      );

      await recordStockMovement(
        {
          stock_sku_id: sku3941Black.id,
          movement_type: 'ยกมา',
          quantity: 30,
          occurred_at: '2026-05-01T00:00:00',
        },
        db,
      );
      await recordStockMovement(
        {
          stock_sku_id: sku3734Red.id,
          movement_type: 'ยกมา',
          quantity: 15,
          occurred_at: '2026-05-01T00:00:00',
        },
        db,
      );

      // Batch 1: Shopee export with 3 orders (1 will later cancel, 1 will later gain return, 1 blank SKU needing manual override)
      const batch1Bytes = await buildWorkbookBytes('orders', [
        SHOPEE_HEADERS,
        [
          'SP-1001',
          'สำเร็จแล้ว',
          '2026-05-05 10:00',
          'กางเกงช้าง',
          '3941(ช้าง)',
          'ดำ',
          2,
          0,
        ],
        [
          'SP-1002',
          'ผู้ซื้อได้รับสินค้าแล้ว โปรดทราบว่าผู้ซื้อสามารถยื่นคำขอคืนเงิน/คืนสินค้าได้จนถึง 2026-05-20',
          '2026-05-06 11:00',
          'กางเกงช้าง',
          '3941 ช้าง',
          'ดำ',
          3,
          0,
        ],
        [
          'SP-1003',
          'ที่ต้องจัดส่ง',
          '2026-05-07 12:00',
          'สินค้าพิเศษ',
          '',
          'สีพิเศษ-แดงสด',
          1,
          0,
        ],
      ]);

      const preview1 = await previewMarketplaceImport(
        {
          channel: 'Shopee',
          buffer: batch1Bytes,
          filename: 'shopee_may_1.xlsx',
          periodLabel: '2026-05',
          affectsStock: true,
        },
        db,
      );
      expect(preview1.totalRows).toBe(3);
      expect(preview1.issueCounts.no_product_code).toBe(1);

      const res1 = await commitMarketplaceImport(preview1, db);
      expect(res1.inserted_count).toBe(3);
      expect(res1.updated_count).toBe(0);

      // Manually resolve SP-1003 in Needs Attention (sets manual_product_override = 1, manual_color_override = 1)
      const linesAfterB1 = await listSaleLinesByBatch(res1.batch_id, db);
      const sp1003 = linesAfterB1.find((l) => l.order_id === 'SP-1003')!;
      await assignLineToProduct(
        { lineId: sp1003.id, productId: p3734.id, saveSkuAlias: false },
        db,
      );
      await resolveLineColor(
        {
          lineId: sp1003.id,
          productId: p3734.id,
          color: 'แดง',
          saveColorAlias: false,
        },
        db,
      );

      // Verify initial COGS & stock:
      // 3941 ช้าง ดำ: 30 - (2 + 3) = 25; 3734 ดอก แดง: 15 - 1 = 14
      // COGS = 5*80 + 1*120 = 520
      let summary = await getDashboardSummary({}, db);
      expect(summary.net_units_sold).toBe(6);
      expect(summary.total_cogs).toBe(520);

      let stocks = await listCurrentStock(db);
      expect(
        stocks.find((s) => s.stock_sku_id === sku3941Black.id)?.current_stock,
      ).toBe(25);
      expect(
        stocks.find((s) => s.stock_sku_id === sku3734Red.id)?.current_stock,
      ).toBe(14);

      // Batch 2: Overlapping Shopee export where:
      // - SP-1001 becomes 'ยกเลิกแล้ว' (net 2 -> 0)
      // - SP-1002 gains returned_qty = 1 (net 3 -> 2)
      // - SP-1003 still has blank Seller SKU & unmapped variation_raw (must NOT overwrite manual overrides!)
      const batch2Bytes = await buildWorkbookBytes('orders', [
        SHOPEE_HEADERS,
        [
          'SP-1001',
          'ยกเลิกแล้ว',
          '2026-05-05 10:00',
          'กางเกงช้าง',
          '3941(ช้าง)',
          'ดำ',
          2,
          0,
        ],
        [
          'SP-1002',
          'สำเร็จแล้ว',
          '2026-05-06 11:00',
          'กางเกงช้าง',
          '3941 ช้าง',
          'ดำ',
          3,
          1,
        ],
        [
          'SP-1003',
          'สำเร็จแล้ว',
          '2026-05-07 12:00',
          'สินค้าพิเศษ',
          '',
          'สีพิเศษ-แดงสด',
          1,
          0,
        ],
      ]);

      const preview2 = await previewMarketplaceImport(
        {
          channel: 'Shopee',
          buffer: batch2Bytes,
          filename: 'shopee_may_2.xlsx',
          periodLabel: '2026-05',
          affectsStock: true,
        },
        db,
      );
      const res2 = await commitMarketplaceImport(preview2, db);
      expect(res2.inserted_count).toBe(0);
      expect(res2.updated_count).toBe(3);

      // Verify zero duplicate sale_lines
      const totalLinesRows = await db.select<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM sale_lines',
      );
      expect(totalLinesRows[0].cnt).toBe(3);

      // Verify SP-1003 preserved manual overrides
      const linesAfterB2 = await listSaleLinesByBatch(res2.batch_id, db);
      const sp1003After = linesAfterB2.find((l) => l.order_id === 'SP-1003')!;
      expect(sp1003After.product_id).toBe(p3734.id);
      expect(sp1003After.stock_sku_id).toBe(sku3734Red.id);
      expect(sp1003After.unit_cost_snapshot).toBe(120);
      expect(sp1003After.manual_product_override).toBe(1);
      expect(sp1003After.manual_color_override).toBe(1);

      // Verify updated COGS & v_current_stock:
      // 3941 ช้าง ดำ: 30 - (0 + 2) = 28; 3734 ดอก แดง: 15 - 1 = 14
      // COGS = 2*80 + 1*120 = 280
      summary = await getDashboardSummary({}, db);
      expect(summary.net_units_sold).toBe(3);
      expect(summary.total_cogs).toBe(280);

      stocks = await listCurrentStock(db);
      expect(
        stocks.find((s) => s.stock_sku_id === sku3941Black.id)?.current_stock,
      ).toBe(28);
      expect(
        stocks.find((s) => s.stock_sku_id === sku3734Red.id)?.current_stock,
      ).toBe(14);
    });
  });

  describe('A6: attentionService resolution & immutable unit_cost_snapshot', () => {
    it('resolves missing products via quickAddProductAndResolve, sibling lines via saveSkuAlias, colors + auto Stock SKU + warnings clearing, and preserves unit_cost_snapshot', async () => {
      const pKnown = await createProduct(
        {
          product_code: '3941',
          pattern: 'ช้าง',
          name: 'กางเกงช้าง',
          unit_cost: 75,
          sale_price: 199,
        },
        db,
      );

      // Import Shopee batch with:
      // - 1 line missing Product (4001 ริ้ว, ขาว)
      // - 2 sibling lines with non-standard Seller SKU ('SPECIAL-EL') and variation ('สีมิดไนท์')
      const bytes = await buildWorkbookBytes('orders', [
        SHOPEE_HEADERS,
        [
          'ATT-1',
          'สำเร็จแล้ว',
          '2026-05-10 10:00',
          'กางเกงริ้ว',
          '4001(ริ้ว)',
          'ขาว',
          2,
          0,
        ],
        [
          'ATT-2',
          'สำเร็จแล้ว',
          '2026-05-10 11:00',
          'ช้างรุ่นพิเศษ',
          'SPECIAL-EL',
          'สีมิดไนท์',
          3,
          0,
        ],
        [
          'ATT-3',
          'สำเร็จแล้ว',
          '2026-05-10 12:00',
          'ช้างรุ่นพิเศษ',
          'SPECIAL-EL',
          'สีมิดไนท์',
          1,
          0,
        ],
      ]);

      const preview = await previewMarketplaceImport(
        {
          channel: 'Shopee',
          buffer: bytes,
          filename: 'attention.xlsx',
          periodLabel: '2026-05',
          affectsStock: true,
        },
        db,
      );
      expect(preview.issueCounts.missing_product_or_cost).toBe(1);
      expect(preview.issueCounts.no_product_code).toBe(2);

      const batch = await commitMarketplaceImport(preview, db);
      expect((await listNeedsAttentionLines(undefined, db)).length).toBe(3);

      // 1. quickAddProductAndResolve creates 4001 ริ้ว with unit_cost=95 and clears missing_product_or_cost
      const quickRes = await quickAddProductAndResolve(
        {
          product_code: '4001',
          pattern: 'ริ้ว',
          name: 'กางเกงริ้ว',
          unit_cost: 95,
          sale_price: 220,
        },
        db,
      );
      expect(quickRes.created).toBe(true);
      expect(quickRes.rematch.productUpdatedCount).toBe(1);
      expect(
        await listNeedsAttentionLines('missing_product_or_cost', db),
      ).toHaveLength(0);

      // ATT-1 still needs color SKU (4001 ริ้ว ขาว doesn't exist yet)
      const att1 = (await listSaleLinesByBatch(batch.batch_id, db)).find(
        (l) => l.order_id === 'ATT-1',
      )!;
      expect(att1.product_id).toBe(quickRes.product.id);
      expect(att1.unit_cost_snapshot).toBe(95);
      expect(att1.stock_sku_id).toBeNull();

      // 2. assignLineToProduct with saveSkuAlias=true resolves ATT-2 AND re-resolves sibling ATT-3
      const att2 = (await listSaleLinesByBatch(batch.batch_id, db)).find(
        (l) => l.order_id === 'ATT-2',
      )!;
      const assignRes = await assignLineToProduct(
        {
          lineId: att2.id,
          productId: pKnown.id,
          saveSkuAlias: true,
          sellerSkuRaw: 'SPECIAL-EL',
          productNameRaw: 'ช้างรุ่นพิเศษ',
          channelScope: 'Shopee',
        },
        db,
      );
      expect(assignRes.savedAlias).not.toBeNull();
      expect(assignRes.rematch.productUpdatedCount).toBe(1); // ATT-3 matched via SKU alias!
      expect(await listNeedsAttentionLines('no_product_code', db)).toHaveLength(
        0,
      );

      // Verify unallocated color warnings exist for both pKnown (4 units) and 4001 ริ้ว (2 units)
      let warnings = await listUnallocatedColorWarnings(db);
      expect(warnings).toHaveLength(2);
      expect(warnings.find((w) => w.product_id === pKnown.id)?.unallocated_units).toBe(4);
      expect(
        warnings.find((w) => w.product_id === quickRes.product.id)
          ?.unallocated_units,
      ).toBe(2);

      // 3. resolveLineColor auto-creates missing Stock SKU (pKnown, 'น้ำเงิน') and saves Color Alias,
      //    re-resolving sibling ATT-3 and clearing pKnown from unallocated warnings!
      const colorRes = await resolveLineColor(
        {
          lineId: att2.id,
          productId: pKnown.id,
          color: 'น้ำเงิน',
          variationRaw: 'สีมิดไนท์',
          saveColorAlias: true,
          lowStockThreshold: 10,
        },
        db,
      );
      expect(colorRes.createdStockSku).toBe(true);
      expect(colorRes.stockSku.low_stock_threshold).toBe(10);
      expect(colorRes.savedAlias?.color).toBe('น้ำเงิน');
      expect(colorRes.rematch?.colorUpdatedCount).toBe(1); // ATT-3 resolved!

      // Resolve ATT-1 color too (creates 4001 ริ้ว ขาว Stock SKU)
      await resolveLineColor(
        {
          lineId: att1.id,
          productId: quickRes.product.id,
          color: 'ขาว',
          saveColorAlias: false,
        },
        db,
      );

      // All Needs Attention items and unallocated color warnings are now cleared
      expect(await listNeedsAttentionLines(undefined, db)).toHaveLength(0);
      warnings = await listUnallocatedColorWarnings(db);
      expect(warnings).toHaveLength(0);

      // Stock reflects deductions (-4 for pKnown น้ำเงิน, -2 for 4001 ริ้ว ขาว)
      const stocks = await listCurrentStock(db);
      expect(
        stocks.find((s) => s.stock_sku_id === colorRes.stockSku.id)
          ?.current_stock,
      ).toBe(-4);

      // 4. unit_cost_snapshot immutability: edit pKnown.unit_cost from 75 -> 150
      await updateProduct(pKnown.id, { unit_cost: 150 }, db);
      const refreshedProduct = await getProductByCodePattern('3941', 'ช้าง', db);
      expect(refreshedProduct?.unit_cost).toBe(150);

      // Historical COGS for ATT-1 (2*95=190) + ATT-2 & ATT-3 (4*75=300) = 490 stays unchanged!
      const summaryBeforeNewImport = await getDashboardSummary({}, db);
      expect(summaryBeforeNewImport.total_cogs).toBe(490);

      // A newly imported line for 3941 ช้าง picks up the new unit_cost = 150 while old lines keep 75
      const newBytes = await buildWorkbookBytes('orders', [
        SHOPEE_HEADERS,
        [
          'ATT-4',
          'สำเร็จแล้ว',
          '2026-05-11 09:00',
          'กางเกงช้าง',
          '3941(ช้าง)',
          'น้ำเงิน',
          1,
          0,
        ],
      ]);
      const newPreview = await previewMarketplaceImport(
        {
          channel: 'Shopee',
          buffer: newBytes,
          filename: 'new_cost.xlsx',
          periodLabel: '2026-05',
          affectsStock: true,
        },
        db,
      );
      await commitMarketplaceImport(newPreview, db);

      const summaryAfterNewImport = await getDashboardSummary({}, db);
      expect(summaryAfterNewImport.total_cogs).toBe(490 + 150);
    });
  });

  describe('A8 & Dashboard: affects_stock = false, rollbackImportBatch, and Shopee + TikTok + Facebook summary', () => {
    it('isolates affects_stock = false from v_current_stock, rolls back batches cleanly, and aggregates Shopee + TikTok + Facebook', async () => {
      const product = await createProduct(
        {
          product_code: '3941',
          pattern: 'ช้าง',
          name: 'กางเกงช้าง',
          unit_cost: 80,
          sale_price: 200,
        },
        db,
      );
      const skuWhite = await createStockSku(
        { product_id: product.id, color: 'ขาว' },
        db,
      );

      // Opening count on May 1 = 50
      await recordStockMovement(
        {
          stock_sku_id: skuWhite.id,
          movement_type: 'ยกมา',
          quantity: 50,
          occurred_at: '2026-05-01T00:00:00',
        },
        db,
      );

      // 1. Historical Shopee batch with affects_stock = false (even with May date, must NOT alter stock!)
      const histBytes = await buildWorkbookBytes('orders', [
        SHOPEE_HEADERS,
        [
          'HIST-SP-1',
          'สำเร็จแล้ว',
          '2026-05-02 10:00',
          'กางเกงช้าง',
          '3941(ช้าง)',
          'ขาว',
          10,
          0,
        ],
      ]);
      const histPreview = await previewMarketplaceImport(
        {
          channel: 'Shopee',
          buffer: histBytes,
          filename: 'hist_shopee.xlsx',
          periodLabel: '2026-04',
          affectsStock: false,
        },
        db,
      );
      await commitMarketplaceImport(histPreview, db);

      expect((await listCurrentStock(db))[0].current_stock).toBe(50);
      expect(await listStockLedger(skuWhite.id, 50, db)).toHaveLength(1); // only ยกมา

      // 2. Active TikTok batch (OrderSKUList with row 2 description) affects_stock = true
      const ttBytes = await buildWorkbookBytes('OrderSKUList', [
        TIKTOK_HEADERS,
        TIKTOK_DESC_ROW,
        [
          'TT-2001',
          'Completed',
          '05/05/2026 14:30:00',
          'Elephant Pants',
          '3941(ช้าง)',
          'ขาว',
          5,
          1,
        ],
      ]);
      const ttPreview = await previewMarketplaceImport(
        {
          channel: 'TikTok',
          buffer: ttBytes,
          filename: 'tiktok_may.xlsx',
          periodLabel: '2026-05',
          affectsStock: true,
        },
        db,
      );
      expect(ttPreview.totalRows).toBe(1);
      const ttBatch = await commitMarketplaceImport(ttPreview, db);

      // 3. Manual Facebook 'ขาย' movement = 3 units
      await recordStockMovement(
        {
          stock_sku_id: skuWhite.id,
          movement_type: 'ขาย',
          quantity: 3,
          channel: 'Facebook',
          occurred_at: '2026-05-06T16:00:00',
          note: 'FB Live order',
        },
        db,
      );

      // Current stock = 50 - 4(TikTok) - 3(Facebook) = 43 (historical affects_stock=false 10 excluded)
      expect((await listCurrentStock(db))[0].current_stock).toBe(43);

      // Dashboard includes all three channels:
      // Shopee (10 units, COGS 800, Rev 2000) + TikTok (4 units, COGS 320, Rev 800) + Facebook (3 units, COGS 240, Rev 600)
      let summary = await getDashboardSummary({}, db);
      expect(summary.net_units_sold).toBe(17);
      expect(summary.total_cogs).toBe(1360);
      expect(summary.total_estimated_revenue).toBe(3400);
      expect(summary.by_product).toHaveLength(1);
      expect(summary.by_product[0]).toMatchObject({
        product_id: product.id,
        net_units_sold: 17,
        cogs: 1360,
        estimated_revenue: 3400,
      });
      expect(summary.by_channel.map((c) => c.channel)).toEqual([
        'Facebook',
        'Shopee',
        'TikTok',
      ]);

      // 4. Rollback TikTok batch cleanly deletes its sale_lines and restores stock to 47
      await rollbackImportBatch(ttBatch.batch_id, db);
      expect(await listSaleLinesByBatch(ttBatch.batch_id, db)).toHaveLength(0);
      expect(
        (await listImportBatches(db)).find((b) => b.id === ttBatch.batch_id),
      ).toBeUndefined();
      expect((await listCurrentStock(db))[0].current_stock).toBe(47);

      summary = await getDashboardSummary({}, db);
      expect(summary.net_units_sold).toBe(13);
      expect(summary.total_cogs).toBe(1040);
      expect(summary.total_estimated_revenue).toBe(2600);
    });
  });

  describe('A11: backupService & imageService contracts', () => {
    it('validates and delegates exportBackupArchive, restoreBackupArchive, and picker helpers', async () => {
      await expect(exportBackupArchive('   ', db)).rejects.toThrow(/required/i);
      await expect(restoreBackupArchive('', db)).rejects.toThrow(/required/i);

      const exported = await exportBackupArchive(
        ' /tmp/p2p-backup.zip ',
        db,
      );
      expect(exported.dest_zip_path).toBe('/tmp/p2p-backup.zip');
      expect(exported.manifest.schema_version).toBe(1);
      expect(db.spies.backupZipCalls).toEqual(['/tmp/p2p-backup.zip']);

      const restored = await restoreBackupArchive(
        ' /tmp/p2p-backup.zip ',
        db,
      );
      expect(restored.manifest.schema_version).toBe(1);
      expect(db.spies.restoreZipCalls).toEqual(['/tmp/p2p-backup.zip']);

      // Dialog cancel returns null
      dialogMocks.save.mockResolvedValueOnce(null);
      expect(await pickAndExportBackup(db)).toBeNull();

      dialogMocks.open.mockResolvedValueOnce(null);
      expect(await pickAndRestoreBackup(db)).toBeNull();

      // Dialog selection triggers backup/restore/xlsx read
      dialogMocks.save.mockResolvedValueOnce('/Users/test/backup.zip');
      const pickedExport = await pickAndExportBackup(db);
      expect(pickedExport?.dest_zip_path).toBe('/Users/test/backup.zip');

      dialogMocks.open.mockResolvedValueOnce('/Users/test/restore.zip');
      const pickedRestore = await pickAndRestoreBackup(db);
      expect(pickedRestore?.manifest.schema_version).toBe(1);

      dialogMocks.open.mockResolvedValueOnce('/Users/test/orders_may.xlsx');
      fsMocks.readFile.mockResolvedValueOnce(new Uint8Array([1, 2, 3]));
      const pickedXlsx = await pickXlsxFile();
      expect(pickedXlsx).toEqual({
        path: '/Users/test/orders_may.xlsx',
        filename: 'orders_may.xlsx',
        buffer: new Uint8Array([1, 2, 3]),
      });
    });

    it('resizes images to WebP capped at 1024px, uploads/removes SKU images, and resolves Tauri asset URLs safely', async () => {
      const product = await createProduct(
        { product_code: '3941', pattern: 'ช้าง', unit_cost: 80 },
        db,
      );
      const sku = await createStockSku(
        { product_id: product.id, color: 'ดำ' },
        db,
      );

      // Mock createImageBitmap + canvas 2D context & toBlob in jsdom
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
      const origCreateElement = document.createElement.bind(document);
      let capturedWidth = 0;
      let capturedHeight = 0;

      vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
        const el = origCreateElement(tagName);
        if (tagName.toLowerCase() === 'canvas') {
          const canvas = el as HTMLCanvasElement;
          vi.spyOn(canvas, 'getContext').mockReturnValue({
            drawImage: drawImageSpy,
          } as unknown as CanvasRenderingContext2D);
          vi.spyOn(canvas, 'toBlob').mockImplementation((cb, type) => {
            capturedWidth = canvas.width;
            capturedHeight = canvas.height;
            expect(type).toBe('image/webp');
            cb(new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46])], { type: 'image/webp' }));
          });
        }
        return el;
      });

      const sourceBlob = new Blob([new Uint8Array([1, 2, 3, 4])], {
        type: 'image/png',
      });

      const webpBytes = await resizeImageToWebP(sourceBlob, 1024, 0.85);
      expect(webpBytes).toEqual(new Uint8Array([0x52, 0x49, 0x46, 0x46]));
      expect(capturedWidth).toBe(1024);
      expect(capturedHeight).toBe(512);
      expect(closeSpy).toHaveBeenCalled();

      const uploaded = await uploadStockSkuImage(sku.id, sourceBlob, db);
      expect(uploaded.relPath).toBe(`images/sku_${sku.id}.webp`);
      expect(uploaded.stockSku.image_rel_path).toBe(`images/sku_${sku.id}.webp`);
      expect(db.spies.savedImages.has(uploaded.relPath)).toBe(true);

      // Outside Tauri -> resolveImageUrl returns null safely
      expect(resolveImageUrl(uploaded.relPath, '/mock/appData')).toBeNull();
      expect(resolveImageUrl(null, '/mock/appData')).toBeNull();
      expect(resolveImageUrl(uploaded.relPath, '   ')).toBeNull();

      // Inside Tauri -> delegates to window.__TAURI_INTERNALS__.convertFileSrc
      (
        window as unknown as {
          __TAURI_INTERNALS__: { convertFileSrc: (path: string) => string };
        }
      ).__TAURI_INTERNALS__ = {
        convertFileSrc: (filePath: string) => `asset://localhost/${encodeURIComponent(filePath)}`,
      };

      expect(resolveImageUrl(uploaded.relPath, '/mock/appData')).toBe(
        `asset://localhost/%2Fmock%2FappData%2Fimages%2Fsku_${sku.id}.webp`,
      );
      expect(
        resolveImageUrl(uploaded.relPath, 'C:\\Users\\Owner\\AppData\\p2p'),
      ).toBe(
        `asset://localhost/C%3A%5CUsers%5COwner%5CAppData%5Cp2p%5Cimages%5Csku_${sku.id}.webp`,
      );

      // Remove image clears file & DB column
      const removed = await removeStockSkuImage(sku.id, uploaded.relPath, db);
      expect(removed.image_rel_path).toBeNull();
      expect(db.spies.deleteSkuImageCalls).toEqual([uploaded.relPath]);
      expect(db.spies.savedImages.has(uploaded.relPath)).toBe(false);
      expect((await getStockSkuById(sku.id, db))?.image_rel_path).toBeNull();
    });
  });
});
