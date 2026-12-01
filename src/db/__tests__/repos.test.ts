import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addChannel,
  addColor,
  addPattern,
  assignSaleLineColor,
  assignSaleLineProduct,
  createProduct,
  createStockSku,
  deleteColorAlias,
  deleteImportBatch,
  deleteSkuAlias,
  getDashboardSummary,
  getProductByCodePattern,
  getProductById,
  getStockSkuById,
  getStockSkuByProductAndColor,
  listChannels,
  listColorAliases,
  listColors,
  listCurrentStock,
  listImportBatches,
  listManualMovements,
  listNeedsAttentionLines,
  listPatterns,
  listProducts,
  listSaleLinesByBatch,
  listSkuAliases,
  listStockLedger,
  listStockSkus,
  listStockSkusWithProduct,
  listUnallocatedColorWarnings,
  recordStockMovement,
  setProductStatus,
  syncUnitCostSnapshotsForProduct,
  updateProduct,
  updateStockSku,
  upsertColorAlias,
  upsertSkuAlias,
  voidStockMovement,
} from '../index';
import {
  createSqliteTestDbClient,
  type SqliteTestDbClient,
} from './sqliteTestClient';

describe('src/db repositories integration (node:sqlite)', () => {
  let db: SqliteTestDbClient;

  beforeEach(() => {
    db = createSqliteTestDbClient();
  });

  afterEach(() => {
    db.close();
  });

  describe('catalogRepo & seeded reference data', () => {
    it('loads seeded channels, patterns, and colors and allows extending them', async () => {
      expect(await listChannels(db)).toEqual(['Facebook', 'Shopee', 'TikTok']);
      expect(await listPatterns(db)).toEqual([
        '(none)',
        'ช้าง',
        'ดอก',
        'พื้น',
        'ริ้ว',
      ]);
      expect(await listColors(db)).toEqual([
        'ขาว',
        'ดำ',
        'น้ำตาล',
        'น้ำเงิน',
        'ฟ้า',
        'เขียว',
        'แดง',
      ]);

      await addChannel('Lazada', db);
      await addPattern('ลายไทย', db);
      await addColor('ม่วง', db);

      expect(await listChannels(db)).toContain('Lazada');
      expect(await listPatterns(db)).toContain('ลายไทย');
      expect(await listColors(db)).toContain('ม่วง');
    });

    it('creates, queries, updates, and deactivates Products and Stock SKUs', async () => {
      const p1 = await createProduct(
        {
          product_code: ' 3941 ',
          pattern: 'ช้าง',
          name: 'กางเกงช้าง ขายาว',
          unit_cost: 85,
          sale_price: 199,
        },
        db,
      );
      expect(p1.product_code).toBe('3941');
      expect(p1.pattern).toBe('ช้าง');
      expect(p1.unit_cost).toBe(85);
      expect(p1.sale_price).toBe(199);
      expect(p1.status).toBe('active');

      const p2 = await createProduct(
        {
          product_code: '3839',
          pattern: '',
          name: 'กางเกงพื้น',
          unit_cost: null,
        },
        db,
      );
      expect(p2.pattern).toBe('(none)');

      expect(await getProductById(p1.id, db)).toEqual(p1);
      expect(await getProductByCodePattern('3941', ' ช้าง ', db)).toEqual(p1);
      expect(await getProductByCodePattern('3839', '', db)).toEqual(p2);

      const updatedP1 = await updateProduct(
        p1.id,
        { unit_cost: 90, note: 'revised fabric cost' },
        db,
      );
      expect(updatedP1.unit_cost).toBe(90);
      expect(updatedP1.note).toBe('revised fabric cost');

      const inactiveP2 = await setProductStatus(p2.id, 'inactive', db);
      expect(inactiveP2.status).toBe('inactive');
      expect((await listProducts(true, db)).map((p) => p.id)).toEqual([
        p2.id,
        p1.id,
      ]);
      expect((await listProducts(false, db)).map((p) => p.id)).toEqual([p1.id]);

      const sku = await createStockSku(
        {
          product_id: p1.id,
          color: 'ดำ',
          low_stock_threshold: 8,
        },
        db,
      );
      expect(sku.color).toBe('ดำ');
      expect(sku.low_stock_threshold).toBe(8);
      expect(await getStockSkuById(sku.id, db)).toEqual(sku);
      expect(await getStockSkuByProductAndColor(p1.id, ' ดำ ', db)).toEqual(
        sku,
      );

      const updatedSku = await updateStockSku(
        sku.id,
        { image_rel_path: 'images/sku_1.webp', low_stock_threshold: 10 },
        db,
      );
      expect(updatedSku.image_rel_path).toBe('images/sku_1.webp');
      expect(updatedSku.low_stock_threshold).toBe(10);

      const skus = await listStockSkus(p1.id, db);
      expect(skus).toHaveLength(1);

      const joined = await listStockSkusWithProduct(db);
      expect(joined).toHaveLength(1);
      expect(joined[0].product_code).toBe('3941');
      expect(joined[0].product_name).toBe('กางเกงช้าง ขายาว');

      await expect(
        createProduct({ product_code: '   ' }, db),
      ).rejects.toThrow(/product_code/i);
      await expect(
        createStockSku(
          { product_id: p1.id, color: 'ขาว', low_stock_threshold: -1 },
          db,
        ),
      ).rejects.toThrow(/low_stock_threshold/i);
    });
  });

  describe('aliasRepo', () => {
    it('upserts global (NULL channel) and channel-scoped SKU aliases and Color aliases without duplicates', async () => {
      const p1 = await createProduct(
        { product_code: '3941', pattern: 'ช้าง', unit_cost: 80 },
        db,
      );
      const p2 = await createProduct(
        { product_code: '3734', pattern: 'ดอก', unit_cost: 90 },
        db,
      );

      const global1 = await upsertSkuAlias(
        {
          channel: null,
          match_type: 'seller_sku',
          raw_value_norm: '  ELEPHANT - 3941 ',
          product_id: p1.id,
        },
        db,
      );
      // Upsert same global key with new product_id updates in place
      const global2 = await upsertSkuAlias(
        {
          channel: '   ',
          match_type: 'seller_sku',
          raw_value_norm: 'elephant - 3941',
          product_id: p2.id,
        },
        db,
      );
      expect(global2.id).toBe(global1.id);
      expect(global2.channel).toBeNull();
      expect(global2.product_id).toBe(p2.id);

      const shopeeAlias = await upsertSkuAlias(
        {
          channel: 'Shopee',
          match_type: 'seller_sku',
          raw_value_norm: 'elephant - 3941',
          product_id: p1.id,
        },
        db,
      );
      expect(shopeeAlias.id).not.toBe(global1.id);
      expect(await listSkuAliases(db)).toHaveLength(2);

      await deleteSkuAlias(shopeeAlias.id, db);
      expect(await listSkuAliases(db)).toHaveLength(1);

      const ca1 = await upsertColorAlias(
        { raw_variation_norm: ' สีดำล้วน ', color: 'ดำ' },
        db,
      );
      const ca2 = await upsertColorAlias(
        { raw_variation_norm: 'สีดำล้วน', color: 'น้ำเงิน' },
        db,
      );
      expect(ca2.id).toBe(ca1.id);
      expect(ca2.color).toBe('น้ำเงิน');
      expect(await listColorAliases(db)).toHaveLength(1);

      await deleteColorAlias(ca1.id, db);
      expect(await listColorAliases(db)).toHaveLength(0);
    });
  });

  describe('A7: stockRepo movement ledger, ยกมา anchoring, duplicate rejection, and void recovery', () => {
    it('supports all 6 movement types, anchors at latest ยกมา, rejects missing channel on ขาย and duplicate ยกมา, and voids cleanly', async () => {
      const product = await createProduct(
        {
          product_code: '3941',
          pattern: 'ช้าง',
          name: 'กางเกงช้าง',
          unit_cost: 80,
          sale_price: 199,
        },
        db,
      );
      const sku = await createStockSku(
        { product_id: product.id, color: 'ขาว', low_stock_threshold: 5 },
        db,
      );

      // Pre-anchor movement: must be ignored once 'ยกมา' anchor exists
      await recordStockMovement(
        {
          stock_sku_id: sku.id,
          movement_type: 'ผลิต',
          quantity: 100,
          occurred_at: '2026-04-15T10:00:00',
          note: 'pre-count production',
        },
        db,
      );

      // Reject 'ขาย' without channel
      await expect(
        recordStockMovement(
          {
            stock_sku_id: sku.id,
            movement_type: 'ขาย',
            quantity: 2,
            occurred_at: '2026-05-01T12:00:00',
          },
          db,
        ),
      ).rejects.toThrow(/channel is required/i);

      // Reject non-positive quantity
      await expect(
        recordStockMovement(
          {
            stock_sku_id: sku.id,
            movement_type: 'ผลิต',
            quantity: 0,
            occurred_at: '2026-05-01T12:00:00',
          },
          db,
        ),
      ).rejects.toThrow(/positive integer/i);

      // Record 'ยกมา' anchor = 30
      const opening = await recordStockMovement(
        {
          stock_sku_id: sku.id,
          movement_type: 'ยกมา',
          quantity: 30,
          occurred_at: '2026-05-01T00:00:00',
          note: 'May physical count',
        },
        db,
      );
      expect(opening.sign).toBe(1);

      // Reject duplicate non-voided 'ยกมา' at identical (stock_sku_id, occurred_at)
      await expect(
        recordStockMovement(
          {
            stock_sku_id: sku.id,
            movement_type: 'ยกมา',
            quantity: 99,
            occurred_at: '2026-05-01T00:00:00',
          },
          db,
        ),
      ).rejects.toThrow(/Duplicate Opening Balance/i);

      // Exercise remaining movement types: ผลิต (+10), ขาย Facebook (-4), คืน (+2), ปรับเพิ่ม (+3), ปรับลด (-1)
      await recordStockMovement(
        {
          stock_sku_id: sku.id,
          movement_type: 'ผลิต',
          quantity: 10,
          occurred_at: '2026-05-02T09:00:00',
        },
        db,
      );
      await recordStockMovement(
        {
          stock_sku_id: sku.id,
          movement_type: 'ขาย',
          quantity: 4,
          channel: 'Facebook',
          occurred_at: '2026-05-02T14:00:00',
          note: 'FB chat sale',
        },
        db,
      );
      await recordStockMovement(
        {
          stock_sku_id: sku.id,
          movement_type: 'คืน',
          quantity: 2,
          channel: 'Facebook',
          occurred_at: '2026-05-03T10:00:00',
        },
        db,
      );
      await recordStockMovement(
        {
          stock_sku_id: sku.id,
          movement_type: 'ปรับเพิ่ม',
          quantity: 3,
          occurred_at: '2026-05-03T11:00:00',
        },
        db,
      );
      const mistakenAdj = await recordStockMovement(
        {
          stock_sku_id: sku.id,
          movement_type: 'ปรับลด',
          quantity: 5,
          occurred_at: '2026-05-03T12:00:00',
          note: 'entered wrong SKU',
        },
        db,
      );

      // 30 + 10 - 4 + 2 + 3 - 5 = 36
      let stockRows = await listCurrentStock(db);
      expect(stockRows).toHaveLength(1);
      expect(stockRows[0].current_stock).toBe(36);
      expect(stockRows[0].last_opening_at).toBe('2026-05-01T00:00:00');

      // Void the mistaken ปรับลด (-5) -> stock recovers to 41
      const voided = await voidStockMovement(
        mistakenAdj.id,
        'wrong SKU selected',
        db,
      );
      expect(voided.voided_at).not.toBeNull();
      expect(voided.void_reason).toBe('wrong SKU selected');

      // Double voiding fails
      await expect(
        voidStockMovement(mistakenAdj.id, 'again', db),
      ).rejects.toThrow(/not found or already voided/i);

      stockRows = await listCurrentStock(db);
      expect(stockRows[0].current_stock).toBe(41);

      const activeManual = await listManualMovements(sku.id, false, db);
      const allManual = await listManualMovements(sku.id, true, db);
      expect(activeManual).toHaveLength(6);
      expect(allManual).toHaveLength(7);

      const ledger = await listStockLedger(sku.id, 50, db);
      expect(ledger).toHaveLength(6);
      expect(ledger[0].movement_type).toBe('ปรับเพิ่ม');

      // Voiding an opening balance allows re-entering 'ยกมา' at the exact same timestamp
      await voidStockMovement(opening.id, 'recount needed', db);
      const correctedOpening = await recordStockMovement(
        {
          stock_sku_id: sku.id,
          movement_type: 'ยกมา',
          quantity: 25,
          occurred_at: '2026-05-01T00:00:00',
          note: 'Corrected opening count',
        },
        db,
      );
      expect(correctedOpening.quantity).toBe(25);
      stockRows = await listCurrentStock(db);
      // 25 + 10 - 4 + 2 + 3 = 36
      expect(stockRows[0].current_stock).toBe(36);
    });
  });

  describe('salesRepo & dashboardRepo', () => {
    it('tracks Needs Attention queues, unallocated color warnings, batch rollback, and multi-channel dashboard summary', async () => {
      const p1 = await createProduct(
        {
          product_code: '3941',
          pattern: 'ช้าง',
          name: 'กางเกงช้าง',
          unit_cost: 80,
          sale_price: 200,
        },
        db,
      );
      const pNoCost = await createProduct(
        {
          product_code: '3839',
          pattern: '(none)',
          name: 'กางเกงพื้น',
          unit_cost: null,
          sale_price: 150,
        },
        db,
      );
      const sku1White = await createStockSku(
        { product_id: p1.id, color: 'ขาว' },
        db,
      );

      // Opening stock = 20 for 3941 ช้าง ขาว
      await recordStockMovement(
        {
          stock_sku_id: sku1White.id,
          movement_type: 'ยกมา',
          quantity: 20,
          occurred_at: '2026-05-01T00:00:00',
        },
        db,
      );
      // Manual Facebook sale of 3 units on 2026-05-03
      await recordStockMovement(
        {
          stock_sku_id: sku1White.id,
          movement_type: 'ขาย',
          quantity: 3,
          channel: 'Facebook',
          occurred_at: '2026-05-03T12:00:00',
          note: 'FB chat',
        },
        db,
      );
      // Voided manual Facebook sale (must NOT appear in dashboard)
      const voidFb = await recordStockMovement(
        {
          stock_sku_id: sku1White.id,
          movement_type: 'ขาย',
          quantity: 10,
          channel: 'Facebook',
          occurred_at: '2026-05-03T13:00:00',
        },
        db,
      );
      await voidStockMovement(voidFb.id, 'duplicate entry', db);

      // Batch 1: Historical affects_stock = 0 (April)
      const histBatch = await db.importBatchTx({
        channel: 'Shopee',
        period_label: '2026-04',
        filename: 'april_hist.xlsx',
        affects_stock: 0,
        imported_at: '2026-04-30T20:00:00',
        lines: [
          {
            order_id: 'SP-APR-1',
            line_key: '3941(ช้าง)|ขาว#1',
            order_date: '2026-04-20T10:00:00',
            order_status_raw: 'สำเร็จ',
            is_cancelled: 0,
            seller_sku_raw: '3941(ช้าง)',
            product_name_raw: 'กางเกงช้าง',
            variation_raw: 'ขาว',
            parsed_code: '3941',
            parsed_pattern: 'ช้าง',
            quantity: 5,
            returned_qty: 0,
            net_quantity: 5,
            product_id: p1.id,
            stock_sku_id: sku1White.id,
            unit_cost_snapshot: 80,
          },
        ],
      });

      // Batch 2: Active May Shopee batch (affects_stock = 1) with attention lines
      const mayShopeeBatch = await db.importBatchTx({
        channel: 'Shopee',
        period_label: '2026-05',
        filename: 'may_shopee.xlsx',
        affects_stock: 1,
        imported_at: '2026-05-10T10:00:00',
        lines: [
          {
            order_id: 'SP-MAY-1',
            line_key: '3941(ช้าง)|ขาว#1',
            order_date: '2026-05-05T10:00:00',
            order_status_raw: 'สำเร็จ',
            is_cancelled: 0,
            seller_sku_raw: '3941(ช้าง)',
            product_name_raw: 'กางเกงช้าง',
            variation_raw: 'ขาว',
            parsed_code: '3941',
            parsed_pattern: 'ช้าง',
            quantity: 4,
            returned_qty: 0,
            net_quantity: 4,
            product_id: p1.id,
            stock_sku_id: sku1White.id,
            unit_cost_snapshot: 80,
          },
          {
            // Unmatched color warning
            order_id: 'SP-MAY-2',
            line_key: '3941(ช้าง)|weird#1',
            order_date: '2026-05-06T11:00:00',
            order_status_raw: 'สำเร็จ',
            is_cancelled: 0,
            seller_sku_raw: '3941(ช้าง)',
            product_name_raw: 'กางเกงช้าง',
            variation_raw: 'สีพิเศษ',
            parsed_code: '3941',
            parsed_pattern: 'ช้าง',
            quantity: 2,
            returned_qty: 0,
            net_quantity: 2,
            product_id: p1.id,
            stock_sku_id: null,
            unit_cost_snapshot: 80,
          },
          {
            // Blank SKU -> no_product_code
            order_id: 'SP-MAY-3',
            line_key: '|ขาว#1',
            order_date: '2026-05-07T12:00:00',
            order_status_raw: 'สำเร็จ',
            is_cancelled: 0,
            seller_sku_raw: '',
            product_name_raw: 'Mystery Item',
            variation_raw: 'ขาว',
            parsed_code: null,
            parsed_pattern: '(none)',
            quantity: 1,
            returned_qty: 0,
            net_quantity: 1,
            product_id: null,
            stock_sku_id: null,
            unit_cost_snapshot: null,
          },
          {
            // Missing cost -> missing_product_or_cost
            order_id: 'SP-MAY-4',
            line_key: '3839|ขาว#1',
            order_date: '2026-05-08T12:00:00',
            order_status_raw: 'สำเร็จ',
            is_cancelled: 0,
            seller_sku_raw: '3839',
            product_name_raw: 'กางเกงพื้น',
            variation_raw: 'ขาว',
            parsed_code: '3839',
            parsed_pattern: '(none)',
            quantity: 2,
            returned_qty: 0,
            net_quantity: 2,
            product_id: pNoCost.id,
            stock_sku_id: null,
            unit_cost_snapshot: null,
          },
        ],
      });

      // Batch 3: TikTok May batch (affects_stock = 1)
      const mayTikTokBatch = await db.importBatchTx({
        channel: 'TikTok',
        period_label: '2026-05',
        filename: 'may_tiktok.xlsx',
        affects_stock: 1,
        imported_at: '2026-05-10T11:00:00',
        lines: [
          {
            order_id: 'TT-MAY-1',
            line_key: '3941(ช้าง)|ขาว#1',
            order_date: '2026-05-09T14:00:00',
            order_status_raw: 'Completed',
            is_cancelled: 0,
            seller_sku_raw: '3941(ช้าง)',
            product_name_raw: 'กางเกงช้าง',
            variation_raw: 'ขาว',
            parsed_code: '3941',
            parsed_pattern: 'ช้าง',
            quantity: 3,
            returned_qty: 1,
            net_quantity: 2,
            product_id: p1.id,
            stock_sku_id: sku1White.id,
            unit_cost_snapshot: 80,
          },
        ],
      });

      expect((await listImportBatches(db)).map((b) => b.id)).toEqual([
        mayTikTokBatch.batch_id,
        mayShopeeBatch.batch_id,
        histBatch.batch_id,
      ]);

      // Stock check: 20 - 3 (FB) - 4 (SP-MAY-1) - 2 (TT-MAY-1) = 11
      // (SP-APR-1 had affects_stock=0 AND occurred before 2026-05-01)
      const stock = await listCurrentStock(db);
      expect(stock[0].current_stock).toBe(11);

      // Attention queues
      expect(await listNeedsAttentionLines('no_product_code', db)).toHaveLength(1);
      expect(
        await listNeedsAttentionLines('missing_product_or_cost', db),
      ).toHaveLength(1);
      expect(await listNeedsAttentionLines('unmatched_color', db)).toHaveLength(2);

      // Unallocated color warnings (p1: 2 units, pNoCost: 2 units)
      const warnings = await listUnallocatedColorWarnings(db);
      expect(warnings).toHaveLength(2);
      expect(warnings.find((w) => w.product_id === p1.id)?.unallocated_units).toBe(2);

      // Dashboard summary across all dates:
      // Shopee: SP-APR-1 (5*80=400, rev 1000) + SP-MAY-1 (4*80=320, rev 800) + SP-MAY-2 (2*80=160, rev 400)
      //         + SP-MAY-3 (1*0=0, rev 0, unresolved) + SP-MAY-4 (2*0=0, rev 300, unresolved) => 14 units, cogs 880, rev 2500
      // TikTok: TT-MAY-1 (2*80=160, rev 400) => 2 units, cogs 160, rev 400
      // Facebook: manual 3*80=240, rev 600 => 3 units, cogs 240, rev 600
      // Total: 19 units, cogs 1280, rev 3500
      const fullSummary = await getDashboardSummary({}, db);
      expect(fullSummary.net_units_sold).toBe(19);
      expect(fullSummary.total_cogs).toBe(1280);
      expect(fullSummary.total_estimated_revenue).toBe(3500);
      expect(fullSummary.unresolved_cost_lines).toBe(2);
      expect(fullSummary.unmatched_color_units).toBe(4);
      expect(fullSummary.by_channel).toEqual([
        {
          channel: 'Facebook',
          net_units_sold: 3,
          cogs: 240,
          estimated_revenue: 600,
          unresolved_cost_lines: 0,
          unmatched_color_units: 0,
        },
        {
          channel: 'Shopee',
          net_units_sold: 14,
          cogs: 880,
          estimated_revenue: 2500,
          unresolved_cost_lines: 2,
          unmatched_color_units: 4,
        },
        {
          channel: 'TikTok',
          net_units_sold: 2,
          cogs: 160,
          estimated_revenue: 400,
          unresolved_cost_lines: 0,
          unmatched_color_units: 0,
        },
      ]);

      // Date-filtered May-only dashboard excludes SP-APR-1
      const maySummary = await getDashboardSummary(
        { startDate: '2026-05-01', endDate: '2026-05-31' },
        db,
      );
      expect(maySummary.net_units_sold).toBe(14);
      expect(maySummary.total_cogs).toBe(880);
      expect(maySummary.total_estimated_revenue).toBe(2500);

      // Update unit_cost on p1 from 80 to 120 -> historical snapshot stays 80
      await updateProduct(p1.id, { unit_cost: 120 }, db);
      const afterCostEdit = await getDashboardSummary({}, db);
      // Note: manual Facebook movement reads p.unit_cost dynamically (3 * 120 = 360, +120 delta)
      // whereas marketplace lines keep unit_cost_snapshot = 80!
      expect(
        afterCostEdit.by_channel.find((c) => c.channel === 'Shopee')?.cogs,
      ).toBe(880);
      expect(
        afterCostEdit.by_channel.find((c) => c.channel === 'TikTok')?.cogs,
      ).toBe(160);

      // Sync cost snapshot on pNoCost after setting unit_cost
      await updateProduct(pNoCost.id, { unit_cost: 60 }, db);
      const synced = await syncUnitCostSnapshotsForProduct(pNoCost.id, db);
      expect(synced).toBe(1);

      // Assign product & color manually and verify manual flags
      const spMay3 = (await listSaleLinesByBatch(mayShopeeBatch.batch_id, db)).find(
        (l) => l.order_id === 'SP-MAY-3',
      )!;
      await assignSaleLineProduct(spMay3.id, p1.id, true, db);
      await assignSaleLineColor(spMay3.id, sku1White.id, true, db);
      const updatedSpMay3 = (
        await listSaleLinesByBatch(mayShopeeBatch.batch_id, db)
      ).find((l) => l.order_id === 'SP-MAY-3')!;
      expect(updatedSpMay3.manual_product_override).toBe(1);
      expect(updatedSpMay3.manual_color_override).toBe(1);
      expect(updatedSpMay3.unit_cost_snapshot).toBe(120);

      // Rollback TikTok batch cleanly deletes its line and restores stock
      await deleteImportBatch(mayTikTokBatch.batch_id, db);
      expect(await listSaleLinesByBatch(mayTikTokBatch.batch_id, db)).toHaveLength(
        0,
      );
      expect((await listCurrentStock(db))[0].current_stock).toBe(12); // 20 - 3(FB) - 4(SP-MAY-1) - 1(SP-MAY-3)
    });
  });
});
