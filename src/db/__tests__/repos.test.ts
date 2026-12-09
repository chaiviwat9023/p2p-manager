import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addChannel,
  addColor,
  addPattern,
  assignSaleLineStockSku,
  createProduct,
  createStockSku,
  deleteChannel,
  deleteColor,
  deleteImportBatch,
  deletePattern,
  deleteSkuAlias,
  getDashboardSummary,
  getProductByCodePattern,
  getProductById,
  getStockSkuById,
  getStockSkuByProductAndColor,
  listChannels,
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
  recordStockMovement,
  setProductStatus,
  syncUnitCostSnapshotsForProduct,
  updateProduct,
  updateStockSku,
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

  describe('catalogRepo, standardized SKUs, cascade updates & safe reference deletes', () => {
    it('loads seeded channels, patterns, and colors, extends them, and safely deletes unused items only', async () => {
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

      // Unused items can be deleted cleanly
      await deleteChannel('Lazada', db);
      await deletePattern('ลายไทย', db);
      await deleteColor('ม่วง', db);
      expect(await listChannels(db)).not.toContain('Lazada');
      expect(await listPatterns(db)).not.toContain('ลายไทย');
      expect(await listColors(db)).not.toContain('ม่วง');

      // Default '(none)' pattern cannot be deleted
      await expect(deletePattern('(none)', db)).rejects.toThrow(/ไม่สามารถลบลายมาตรฐาน/);

      // Referenced items fail gracefully with Thai messages
      const p = await createProduct(
        { product_code: '3941', pattern: 'ช้าง', unit_cost: 80 },
        db,
      );
      const sku = await createStockSku({ product_id: p.id, color: 'ดำ' }, db);
      await recordStockMovement(
        {
          stock_sku_id: sku.id,
          movement_type: 'ขาย',
          quantity: 1,
          channel: 'Facebook',
          occurred_at: '2026-05-01T10:00:00',
        },
        db,
      );

      await expect(deletePattern('ช้าง', db)).rejects.toThrow(/ไม่สามารถลบลาย/);
      await expect(deleteColor('ดำ', db)).rejects.toThrow(/ไม่สามารถลบสี/);
      await expect(deleteChannel('Facebook', db)).rejects.toThrow(
        /ไม่สามารถลบช่องทางขาย/,
      );
    });

    it('auto-generates standardized SKU codes, supports custom SKU opt-in, and cascades updateProduct safely without partial writes', async () => {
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

      // Auto-generated SKU with pattern: 3941-ช้าง-ดำ
      const skuAuto = await createStockSku(
        { product_id: p1.id, color: 'ดำ', low_stock_threshold: 8 },
        db,
      );
      expect(skuAuto.sku_code).toBe('3941-ช้าง-ดำ');
      expect(skuAuto.sku_code_norm).toBe('3941-ช้าง-ดำ');
      expect(skuAuto.is_custom_sku).toBe(0);
      expect(await getStockSkuById(skuAuto.id, db)).toEqual(skuAuto);
      expect(await getStockSkuByProductAndColor(p1.id, ' ดำ ', db)).toEqual(
        skuAuto,
      );

      // Auto-generated SKU with (none) pattern: 3839-ขาว
      const skuNoPattern = await createStockSku(
        { product_id: p2.id, color: 'ขาว' },
        db,
      );
      expect(skuNoPattern.sku_code).toBe('3839-ขาว');
      expect(skuNoPattern.is_custom_sku).toBe(0);

      // Custom SKU opt-in on p1
      const skuCustom = await createStockSku(
        {
          product_id: p1.id,
          color: 'แดง',
          is_custom_sku: true,
          sku_code: 'LEGACY-RED-01',
        },
        db,
      );
      expect(skuCustom.sku_code).toBe('LEGACY-RED-01');
      expect(skuCustom.sku_code_norm).toBe('legacy-red-01');
      expect(skuCustom.is_custom_sku).toBe(1);

      // Reject empty custom SKU and duplicate SKU (case-insensitive)
      await expect(
        createStockSku(
          { product_id: p1.id, color: 'เขียว', is_custom_sku: true, sku_code: '  ' },
          db,
        ),
      ).rejects.toThrow(/กรุณาระบุรหัส SKU/);

      await expect(
        createStockSku(
          {
            product_id: p1.id,
            color: 'เขียว',
            is_custom_sku: true,
            sku_code: 'legacy-red-01',
          },
          db,
        ),
      ).rejects.toThrow(/ซ้ำ/);

      // Update product_code on p1 -> cascades to auto SKU, preserves custom SKU!
      const updatedP1 = await updateProduct(
        p1.id,
        { product_code: '4941', unit_cost: 90, note: 'revised fabric cost' },
        db,
      );
      expect(updatedP1.product_code).toBe('4941');
      expect(updatedP1.unit_cost).toBe(90);

      const skuAutoAfter = (await getStockSkuById(skuAuto.id, db))!;
      const skuCustomAfter = (await getStockSkuById(skuCustom.id, db))!;
      expect(skuAutoAfter.sku_code).toBe('4941-ช้าง-ดำ');
      expect(skuAutoAfter.sku_code_norm).toBe('4941-ช้าง-ดำ');
      expect(skuCustomAfter.sku_code).toBe('LEGACY-RED-01');
      expect(skuCustomAfter.is_custom_sku).toBe(1);

      // Pre-check collision on updateProduct: create a custom SKU on p2 with '5000-ช้าง-ดำ',
      // then try renaming p1 to '5000' -> MUST fail with Thai error and leave p1 & children unchanged!
      await createStockSku(
        {
          product_id: p2.id,
          color: 'ฟ้า',
          is_custom_sku: true,
          sku_code: '5000-ช้าง-ดำ',
        },
        db,
      );
      await expect(
        updateProduct(p1.id, { product_code: '5000' }, db),
      ).rejects.toThrow(/ซ้ำ/);
      expect((await getProductById(p1.id, db))?.product_code).toBe('4941');
      expect((await getStockSkuById(skuAuto.id, db))?.sku_code).toBe('4941-ช้าง-ดำ');

      // Toggling custom SKU back to auto recomputes standard SKU
      const revertedToAuto = await updateStockSku(
        skuCustom.id,
        { is_custom_sku: false, image_rel_path: 'images/sku_2.webp' },
        db,
      );
      expect(revertedToAuto.is_custom_sku).toBe(0);
      expect(revertedToAuto.sku_code).toBe('4941-ช้าง-แดง');
      expect(revertedToAuto.image_rel_path).toBe('images/sku_2.webp');

      // Status filtering & joined list
      const inactiveP2 = await setProductStatus(p2.id, 'inactive', db);
      expect(inactiveP2.status).toBe('inactive');
      expect((await listProducts(false, db)).map((p) => p.id)).toEqual([p1.id]);

      const skus = await listStockSkus(p1.id, db);
      expect(skus).toHaveLength(2);

      const joined = await listStockSkusWithProduct(db);
      expect(joined.find((s) => s.id === skuAuto.id)?.sku_code).toBe('4941-ช้าง-ดำ');
      expect(joined.find((s) => s.id === skuAuto.id)?.product_name).toBe(
        'กางเกงช้าง ขายาว',
      );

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

  describe('aliasRepo (retargeted to stock_sku_id)', () => {
    it('upserts global (NULL channel) and channel-scoped SKU aliases pointing to stock_sku_id without duplicates', async () => {
      const p1 = await createProduct(
        { product_code: '3941', pattern: 'ช้าง', unit_cost: 80 },
        db,
      );
      const sku1 = await createStockSku({ product_id: p1.id, color: 'ดำ' }, db);
      const sku2 = await createStockSku({ product_id: p1.id, color: 'ขาว' }, db);

      const global1 = await upsertSkuAlias(
        {
          channel: null,
          match_type: 'seller_sku',
          raw_value_norm: '  ELEPHANT - 3941 ',
          stock_sku_id: sku1.id,
        },
        db,
      );
      // Upsert same global key with new stock_sku_id updates in place
      const global2 = await upsertSkuAlias(
        {
          channel: '   ',
          match_type: 'seller_sku',
          raw_value_norm: 'elephant - 3941',
          stock_sku_id: sku2.id,
        },
        db,
      );
      expect(global2.id).toBe(global1.id);
      expect(global2.channel).toBeNull();
      expect(global2.stock_sku_id).toBe(sku2.id);

      const shopeeAlias = await upsertSkuAlias(
        {
          channel: 'Shopee',
          match_type: 'seller_sku',
          raw_value_norm: 'elephant - 3941',
          stock_sku_id: sku1.id,
        },
        db,
      );
      expect(shopeeAlias.id).not.toBe(global1.id);
      expect(await listSkuAliases(db)).toHaveLength(2);

      await deleteSkuAlias(shopeeAlias.id, db);
      expect(await listSkuAliases(db)).toHaveLength(1);
    });
  });

  describe('A7: stockRepo 4 movement types, ยกมา anchoring, duplicate rejection, and void recovery', () => {
    it('supports all 4 v2 movement types, exposes sku_code, anchors at latest ยกมา, rejects missing channel on ขาย and duplicate ยกมา, and voids cleanly', async () => {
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
          movement_type: 'รับเข้า',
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
            movement_type: 'รับเข้า',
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

      // Exercise remaining v2 movement types: รับเข้า (+15), ขาย Facebook (-4), ปรับลด (-5)
      await recordStockMovement(
        {
          stock_sku_id: sku.id,
          movement_type: 'รับเข้า',
          quantity: 15,
          occurred_at: '2026-05-02T09:00:00',
          note: 'production batch + return',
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

      // 30 + 15 - 4 - 5 = 36
      let stockRows = await listCurrentStock(db);
      expect(stockRows).toHaveLength(1);
      expect(stockRows[0].sku_code).toBe('3941-ช้าง-ขาว');
      expect(stockRows[0].is_custom_sku).toBe(0);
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
      expect(activeManual).toHaveLength(4);
      expect(allManual).toHaveLength(5);

      const ledger = await listStockLedger(sku.id, 50, db);
      expect(ledger).toHaveLength(4);
      expect(ledger[0].movement_type).toBe('ขาย');
      expect(ledger[0].sku_code).toBe('3941-ช้าง-ขาว');
      expect(ledger[0].is_custom_sku).toBe(0);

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
      // 25 + 15 - 4 = 36
      expect(stockRows[0].current_stock).toBe(36);
    });
  });

  describe('salesRepo & dashboardRepo (v2 attention queues + day/week/month time series)', () => {
    it('tracks unmatched_sku & missing_cost queues, atomic assignSaleLineStockSku, batch rollback, and daily/weekly/monthly dashboard summaries', async () => {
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
      const skuNoCostWhite = await createStockSku(
        { product_id: pNoCost.id, color: 'ขาว' },
        db,
      );

      // Opening stock = 20 for 3941-ช้าง-ขาว
      await recordStockMovement(
        {
          stock_sku_id: sku1White.id,
          movement_type: 'ยกมา',
          quantity: 20,
          occurred_at: '2026-05-01T00:00:00',
        },
        db,
      );
      // Manual Facebook sale of 3 units on 2026-05-03 (Sunday, week of 2026-04-27)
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
            line_key: '3941-ช้าง-ขาว|ขาว#1',
            order_date: '2026-04-20T10:00:00',
            order_status_raw: 'สำเร็จ',
            is_cancelled: 0,
            seller_sku_raw: '3941-ช้าง-ขาว',
            product_name_raw: 'กางเกงช้าง',
            variation_raw: 'ขาว',
            quantity: 5,
            returned_qty: 0,
            net_quantity: 5,
            product_id: p1.id,
            stock_sku_id: sku1White.id,
            unit_cost_snapshot: 80,
          },
        ],
      });

      // Batch 2: Active May Shopee batch (affects_stock = 1) with unmatched_sku & missing_cost
      const mayShopeeBatch = await db.importBatchTx({
        channel: 'Shopee',
        period_label: '2026-05',
        filename: 'may_shopee.xlsx',
        affects_stock: 1,
        imported_at: '2026-05-10T10:00:00',
        lines: [
          {
            order_id: 'SP-MAY-1',
            line_key: '3941-ช้าง-ขาว|ขาว#1',
            order_date: '2026-05-05T10:00:00',
            order_status_raw: 'สำเร็จ',
            is_cancelled: 0,
            seller_sku_raw: '3941-ช้าง-ขาว',
            product_name_raw: 'กางเกงช้าง',
            variation_raw: 'ขาว',
            quantity: 4,
            returned_qty: 0,
            net_quantity: 4,
            product_id: p1.id,
            stock_sku_id: sku1White.id,
            unit_cost_snapshot: 80,
          },
          {
            // unmatched_sku
            order_id: 'SP-MAY-2',
            line_key: '|ขาว#1',
            order_date: '2026-05-07T12:00:00',
            order_status_raw: 'สำเร็จ',
            is_cancelled: 0,
            seller_sku_raw: '',
            product_name_raw: 'Mystery Item',
            variation_raw: 'ขาว',
            quantity: 1,
            returned_qty: 0,
            net_quantity: 1,
            product_id: null,
            stock_sku_id: null,
            unit_cost_snapshot: null,
          },
          {
            // missing_cost (matched to skuNoCostWhite, but pNoCost.unit_cost is NULL)
            order_id: 'SP-MAY-3',
            line_key: '3839-ขาว|ขาว#1',
            order_date: '2026-05-08T12:00:00',
            order_status_raw: 'สำเร็จ',
            is_cancelled: 0,
            seller_sku_raw: '3839-ขาว',
            product_name_raw: 'กางเกงพื้น',
            variation_raw: 'ขาว',
            quantity: 2,
            returned_qty: 0,
            net_quantity: 2,
            product_id: pNoCost.id,
            stock_sku_id: skuNoCostWhite.id,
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
            line_key: '3941-ช้าง-ขาว|ขาว#1',
            order_date: '2026-05-05T14:00:00',
            order_status_raw: 'Completed',
            is_cancelled: 0,
            seller_sku_raw: '3941-ช้าง-ขาว',
            product_name_raw: 'กางเกงช้าง',
            variation_raw: 'ขาว',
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

      // Stock check for 3941-ช้าง-ขาว: 20 - 3 (FB) - 4 (SP-MAY-1) - 2 (TT-MAY-1) = 11
      const stock = await listCurrentStock(db);
      expect(
        stock.find((s) => s.stock_sku_id === sku1White.id)?.current_stock,
      ).toBe(11);

      // Attention queues (2 orthogonal issue types)
      const unmatchedQueue = await listNeedsAttentionLines('unmatched_sku', db);
      expect(unmatchedQueue).toHaveLength(1);
      expect(unmatchedQueue[0].order_id).toBe('SP-MAY-2');
      expect(unmatchedQueue[0].issues).toEqual(['unmatched_sku']);

      const missingCostQueue = await listNeedsAttentionLines('missing_cost', db);
      expect(missingCostQueue).toHaveLength(1);
      expect(missingCostQueue[0].order_id).toBe('SP-MAY-3');
      expect(missingCostQueue[0].sku_code).toBe('3839-ขาว');
      expect(missingCostQueue[0].color).toBe('ขาว');
      expect(missingCostQueue[0].issues).toEqual(['missing_cost']);

      // Dashboard summary across all dates (default granularity = 'day')
      // Shopee: SP-APR-1 (5*80=400, rev 1000) + SP-MAY-1 (4*80=320, rev 800) + SP-MAY-2 (1, unresolved) + SP-MAY-3 (2, rev 300, unresolved) => 12 units, cogs 720, rev 2100
      // TikTok: TT-MAY-1 (2*80=160, rev 400) => 2 units, cogs 160, rev 400
      // Facebook: manual 3*80=240, rev 600 => 3 units, cogs 240, rev 600
      // Total: 17 units, cogs 1120, rev 3100
      const dailySummary = await getDashboardSummary({ granularity: 'day' }, db);
      expect(dailySummary.net_units_sold).toBe(17);
      expect(dailySummary.total_cogs).toBe(1120);
      expect(dailySummary.total_estimated_revenue).toBe(3100);
      expect(dailySummary.unresolved_cost_lines).toBe(2);
      expect(dailySummary.by_channel).toEqual([
        {
          channel: 'Facebook',
          net_units_sold: 3,
          cogs: 240,
          estimated_revenue: 600,
          unresolved_cost_lines: 0,
        },
        {
          channel: 'Shopee',
          net_units_sold: 12,
          cogs: 720,
          estimated_revenue: 2100,
          unresolved_cost_lines: 2,
        },
        {
          channel: 'TikTok',
          net_units_sold: 2,
          cogs: 160,
          estimated_revenue: 400,
          unresolved_cost_lines: 0,
        },
      ]);
      // 2026-05-05 combines SP-MAY-1 (4) + TT-MAY-1 (2) = 6 units
      expect(dailySummary.by_period.map((p) => p.bucket_key)).toEqual([
        '2026-04-20',
        '2026-05-03',
        '2026-05-05',
        '2026-05-07',
        '2026-05-08',
      ]);
      expect(
        dailySummary.by_period.find((p) => p.bucket_key === '2026-05-05'),
      ).toMatchObject({
        net_units_sold: 6,
        cogs: 480,
        estimated_revenue: 1200,
      });

      // Weekly granularity (Monday-start):
      // 2026-04-20 (Mon) -> week 2026-04-20 (5 units)
      // 2026-05-03 (Sun) -> week 2026-04-27 (3 units)
      // 2026-05-05/07/08 -> week 2026-05-04 (6 + 1 + 2 = 9 units)
      const weeklySummary = await getDashboardSummary({ granularity: 'week' }, db);
      expect(weeklySummary.by_period.map((p) => p.bucket_key)).toEqual([
        '2026-04-20',
        '2026-04-27',
        '2026-05-04',
      ]);
      expect(
        weeklySummary.by_period.find((p) => p.bucket_key === '2026-05-04')
          ?.net_units_sold,
      ).toBe(9);

      // Monthly granularity: 2026-04 (5 units), 2026-05 (12 units)
      const monthlySummary = await getDashboardSummary(
        { granularity: 'month' },
        db,
      );
      expect(monthlySummary.by_period.map((p) => p.bucket_key)).toEqual([
        '2026-04',
        '2026-05',
      ]);
      expect(monthlySummary.by_period[0].net_units_sold).toBe(5);
      expect(monthlySummary.by_period[1].net_units_sold).toBe(12);

      // Date-filtered May-only dashboard excludes SP-APR-1
      const maySummary = await getDashboardSummary(
        { startDate: '2026-05-01', endDate: '2026-05-31' },
        db,
      );
      expect(maySummary.net_units_sold).toBe(12);
      expect(maySummary.total_cogs).toBe(720);

      // Update unit_cost on p1 from 80 to 120 -> marketplace snapshots stay 80
      await updateProduct(p1.id, { unit_cost: 120 }, db);
      const afterCostEdit = await getDashboardSummary({}, db);
      expect(
        afterCostEdit.by_channel.find((c) => c.channel === 'Shopee')?.cogs,
      ).toBe(720);
      expect(
        afterCostEdit.by_channel.find((c) => c.channel === 'TikTok')?.cogs,
      ).toBe(160);

      // Sync cost snapshot on pNoCost after setting unit_cost
      await updateProduct(pNoCost.id, { unit_cost: 60 }, db);
      const synced = await syncUnitCostSnapshotsForProduct(pNoCost.id, db);
      expect(synced).toBe(1);

      // Atomic assignSaleLineStockSku sets product_id, stock_sku_id, unit_cost_snapshot, manual_override = 1
      const spMay2 = (await listSaleLinesByBatch(mayShopeeBatch.batch_id, db)).find(
        (l) => l.order_id === 'SP-MAY-2',
      )!;
      await assignSaleLineStockSku(spMay2.id, sku1White.id, true, db);
      const updatedSpMay2 = (
        await listSaleLinesByBatch(mayShopeeBatch.batch_id, db)
      ).find((l) => l.order_id === 'SP-MAY-2')!;
      expect(updatedSpMay2.stock_sku_id).toBe(sku1White.id);
      expect(updatedSpMay2.product_id).toBe(p1.id);
      expect(updatedSpMay2.unit_cost_snapshot).toBe(120);
      expect(updatedSpMay2.manual_override).toBe(1);

      // Rollback TikTok batch cleanly deletes its line and restores stock
      await deleteImportBatch(mayTikTokBatch.batch_id, db);
      expect(await listSaleLinesByBatch(mayTikTokBatch.batch_id, db)).toHaveLength(
        0,
      );
      // 20 - 3(FB) - 4(SP-MAY-1) - 1(SP-MAY-2) = 12
      expect(
        (await listCurrentStock(db)).find((s) => s.stock_sku_id === sku1White.id)
          ?.current_stock,
      ).toBe(12);
    });
  });
});
