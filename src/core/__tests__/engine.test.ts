import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  aggregateByChannel,
  aggregateByProduct,
  computeNetUnits,
  parseMarketplaceWorkbook,
  resolveSaleLines,
  type ProductCatalogEntry,
  type RawSaleLine,
  type ResolutionContext,
  type StockSkuEntry,
} from '../index';

async function createWorkbookBuffer(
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

const BASE_COLORS = ['ขาว', 'ดำ', 'น้ำตาล', 'แดง', 'น้ำเงิน', 'ฟ้า', 'เขียว'];

function createBaseContext(overrides: Partial<ResolutionContext> = {}): ResolutionContext {
  const products: ProductCatalogEntry[] = [
    {
      id: 1,
      product_code: '3941',
      pattern: 'ช้าง',
      name: 'กางเกงช้าง 3941',
      unit_cost: 75,
      sale_price: 159,
      status: 'active',
    },
    {
      id: 2,
      product_code: '3941',
      pattern: '(none)',
      name: 'กางเกง 3941 พื้นฐาน',
      unit_cost: 70,
      sale_price: 149,
      status: 'active',
    },
    {
      id: 3,
      product_code: '3839',
      pattern: 'พื้น',
      name: 'กางเกงลายพื้น 3839',
      unit_cost: 80,
      sale_price: 179,
      status: 'active',
    },
    {
      id: 4,
      product_code: '0042',
      pattern: 'ช้าง',
      name: 'รุ่นรหัสศูนย์นำ 0042',
      unit_cost: 90,
      sale_price: 199,
      status: 'active',
    },
    {
      id: 5,
      product_code: '4010',
      pattern: 'ดอก',
      name: 'รุ่นยังไม่ใส่ต้นทุน',
      unit_cost: null,
      sale_price: 189,
      status: 'active',
    },
  ];

  const stockSkus: StockSkuEntry[] = [
    { id: 101, product_id: 1, color: 'ดำ', status: 'active' },
    { id: 102, product_id: 1, color: 'น้ำเงิน', status: 'active' },
    { id: 103, product_id: 1, color: 'ฟ้า', status: 'active' },
    { id: 201, product_id: 2, color: 'ขาว', status: 'active' },
    { id: 301, product_id: 3, color: 'เขียว', status: 'active' },
    { id: 401, product_id: 4, color: 'แดง', status: 'active' },
    { id: 501, product_id: 5, color: 'ดำ', status: 'active' },
  ];

  return {
    products,
    stockSkus,
    colors: BASE_COLORS,
    skuAliases: [],
    colorAliases: [],
    ...overrides,
  };
}

describe('computeNetUnits (A4)', () => {
  it('returns 0 net units for cancelled status "ยกเลิกแล้ว" regardless of quantities', () => {
    expect(computeNetUnits('ยกเลิกแล้ว', 5, 0)).toEqual({
      is_cancelled: true,
      net_quantity: 0,
    });
    expect(computeNetUnits('  ยกเลิกแล้ว  ', 2, 1)).toEqual({
      is_cancelled: true,
      net_quantity: 0,
    });
  });

  it('treats refund-window status with embedded date as active and floors qty - returned_qty at 0', () => {
    const refundWindowStatus =
      'ผู้ซื้อได้รับสินค้าแล้ว โปรดทราบว่าผู้ซื้อสามารถยื่นคำขอคืนเงิน/คืนสินค้าได้จนถึง 2026-06-07';

    expect(computeNetUnits(refundWindowStatus, 3, 1)).toEqual({
      is_cancelled: false,
      net_quantity: 2,
    });
    expect(computeNetUnits('สำเร็จแล้ว', 1, 3)).toEqual({
      is_cancelled: false,
      net_quantity: 0,
    });
  });

  it('coerces string numeric quantities defensively', () => {
    expect(
      computeNetUnits(
        'สำเร็จแล้ว',
        '2' as unknown as number,
        '1' as unknown as number,
      ),
    ).toEqual({
      is_cancelled: false,
      net_quantity: 1,
    });
  });
});

describe('ExcelJS synthetic workbook parsing + engine resolution (A2, A3, A4, A6, A10)', () => {
  it('parses Shopee (orders) & TikTok (OrderSKUList) dates, string numbers, and resolves products/COGS/Needs Attention', async () => {
    const shopeeBuf = await createWorkbookBuffer('orders', [
      [
        'หมายเลขคำสั่งซื้อ',
        'สถานะการสั่งซื้อ',
        'วันที่ทำการสั่งซื้อ',
        'ชื่อสินค้า',
        'เลขอ้างอิง SKU (SKU Reference No.)',
        'ชื่อตัวเลือก',
        'จำนวน',
        'จำนวนที่ส่งคืน',
      ],
      // Active normal line with SKU variant + refund-window status + string numbers ("3" - "1" = 2)
      [
        'SP-001',
        'ผู้ซื้อได้รับสินค้าแล้ว โปรดทราบว่าผู้ซื้อสามารถยื่นคำขอคืนเงิน/คืนสินค้าได้จนถึง 2026-06-07',
        '2026-05-01 18:35',
        'กางเกงช้าง',
        '3941 (ช้าง)',
        'ดำ',
        '3',
        '1',
      ],
      // Unmatched color (non-blocking for COGS)
      [
        'SP-002',
        'สำเร็จแล้ว',
        '2026-05-02 09:00',
        'กางเกงช้าง',
        '3941ช้าง',
        'ม่วงพาสเทล',
        '2',
        '0',
      ],
      // Cancelled line -> 0 net units, excluded from Needs Attention even with missing SKU/color
      [
        'SP-003',
        'ยกเลิกแล้ว',
        '2026-05-03 10:15',
        'สินค้าไม่มีรหัส',
        '',
        'คละสี',
        '4',
        '0',
      ],
      // Blank Seller SKU (active) -> no_product_code
      [
        'SP-004',
        'สำเร็จแล้ว',
        '2026-05-04 11:20',
        'กางเกงแฟชั่น',
        null,
        'ขาว',
        '1',
        '0',
      ],
    ]);

    const tiktokBuf = await createWorkbookBuffer('OrderSKUList', [
      [
        'Order ID',
        'Order Status',
        'SKU ID',
        'Seller SKU',
        'Product Name',
        'Variation',
        'Quantity',
        'Sku Quantity of return',
        'Created Time',
      ],
      [
        'Desc Order ID',
        'Desc Order Status',
        'Desc SKU ID',
        'Desc Seller SKU',
        'Desc Product Name',
        'Desc Variation',
        'Desc Qty',
        'Desc Return',
        'Desc Created Time',
      ],
      // Day-first pitfall: '01/05/2026 07:59:10' MUST be 2026-05-01T07:59:10, NOT 2026-01-05
      [
        'TT-001',
        'จัดส่งแล้ว',
        '99001',
        '3839(พื้น)',
        'กางเกงพื้น',
        'สีเขียวเข้ม',
        '2',
        '0',
        '01/05/2026 07:59:10',
      ],
      // Leading-zero product code preserved as string '0042'
      [
        'TT-002',
        'เสร็จสมบูรณ์',
        '99002',
        '0042 ช้าง',
        'รุ่นศูนย์นำ',
        'แดง',
        '1',
        '0',
        '18/05/2026 14:30:00',
      ],
      // Missing unit_cost -> missing_product_or_cost
      [
        'TT-003',
        'เสร็จสมบูรณ์',
        '99003',
        '4010(ดอก)',
        'รุ่นยังไม่ใส่ต้นทุน',
        'ดำ',
        '2',
        '0',
        '19/05/2026 16:00:00',
      ],
      // Unrecognized code -> missing_product_or_cost
      [
        'TT-004',
        'เสร็จสมบูรณ์',
        '99004',
        '9999(ช้าง)',
        'รุ่นไม่มีในแคตตาล็อก',
        'ดำ',
        '1',
        '0',
        '20/05/2026 08:15:00',
      ],
    ]);

    const shopeePreview = await parseMarketplaceWorkbook('Shopee', shopeeBuf);
    const tiktokPreview = await parseMarketplaceWorkbook('TikTok', tiktokBuf);

    expect(shopeePreview.lines).toHaveLength(4);
    expect(shopeePreview.lines[0].order_date).toBe('2026-05-01T18:35:00');
    expect(shopeePreview.lines[0].quantity).toBe(3);
    expect(shopeePreview.lines[0].returned_qty).toBe(1);

    expect(tiktokPreview.lines).toHaveLength(4);
    expect(tiktokPreview.lines[0].order_date).toBe('2026-05-01T07:59:10');
    expect(tiktokPreview.lines[0].order_date?.startsWith('2026-01-05')).toBe(false);

    const ctx = createBaseContext({
      colorAliases: [{ raw_variation_norm: 'สีเขียวเข้ม', color: 'เขียว' }],
    });

    const { resolved, summary } = resolveSaleLines(
      [...shopeePreview.lines, ...tiktokPreview.lines],
      ctx,
    );

    // SP-001: 3941(ช้าง), net=2, unit_cost=75 -> cogs=150, rev=318, no issues
    expect(resolved[0].parsed_code).toBe('3941');
    expect(resolved[0].parsed_pattern).toBe('ช้าง');
    expect(resolved[0].is_cancelled).toBe(false);
    expect(resolved[0].net_quantity).toBe(2);
    expect(resolved[0].stock_sku_id).toBe(101);
    expect(resolved[0].cogs).toBe(150);
    expect(resolved[0].estimated_revenue).toBe(318);
    expect(resolved[0].issues).toEqual([]);

    // SP-002: unmatched_color non-blocking for COGS (2 * 75 = 150)
    expect(resolved[1].product_id).toBe(1);
    expect(resolved[1].stock_sku_id).toBeNull();
    expect(resolved[1].cogs).toBe(150);
    expect(resolved[1].estimated_revenue).toBe(318);
    expect(resolved[1].issues).toEqual(['unmatched_color']);

    // SP-003: cancelled -> 0 net units, zero issues (excluded from Needs Attention)
    expect(resolved[2].is_cancelled).toBe(true);
    expect(resolved[2].net_quantity).toBe(0);
    expect(resolved[2].issues).toEqual([]);

    // SP-004: blank Seller SKU -> no_product_code
    expect(resolved[3].parsed_code).toBeNull();
    expect(resolved[3].cogs).toBeNull();
    expect(resolved[3].issues).toEqual(['no_product_code']);

    // TT-001: rare pattern 'พื้น', color alias 'สีเขียวเข้ม' -> 'เขียว'
    expect(resolved[4].parsed_code).toBe('3839');
    expect(resolved[4].parsed_pattern).toBe('พื้น');
    expect(resolved[4].product_id).toBe(3);
    expect(resolved[4].stock_sku_id).toBe(301);
    expect(resolved[4].cogs).toBe(160);
    expect(resolved[4].estimated_revenue).toBe(358);
    expect(resolved[4].issues).toEqual([]);

    // TT-002: leading-zero code '0042' preserved as string and matched
    expect(resolved[5].parsed_code).toBe('0042');
    expect(resolved[5].product_id).toBe(4);
    expect(resolved[5].stock_sku_id).toBe(401);
    expect(resolved[5].cogs).toBe(90);
    expect(resolved[5].issues).toEqual([]);

    // TT-003: product exists but unit_cost is null -> missing_product_or_cost
    expect(resolved[6].product_id).toBe(5);
    expect(resolved[6].stock_sku_id).toBe(501);
    expect(resolved[6].cogs).toBeNull();
    expect(resolved[6].estimated_revenue).toBe(378);
    expect(resolved[6].issues).toEqual(['missing_product_or_cost']);

    // TT-004: parsed_code '9999' not in catalog -> missing_product_or_cost
    expect(resolved[7].parsed_code).toBe('9999');
    expect(resolved[7].product_id).toBeNull();
    expect(resolved[7].issues).toEqual(['missing_product_or_cost']);

    // Summary rollups
    expect(summary.total_lines).toBe(8);
    expect(summary.cancelled_lines).toBe(1);
    expect(summary.active_lines).toBe(7);
    expect(summary.net_units_sold).toBe(11); // 2 + 2 + 0 + 1 + 2 + 1 + 2 + 1
    expect(summary.cogs).toBe(150 + 150 + 160 + 90); // 550
    expect(summary.estimated_revenue).toBe(318 + 318 + 358 + 199 + 378); // 1571
    expect(summary.unresolved_cost_lines).toBe(3); // SP-004, TT-003, TT-004
    expect(summary.unmatched_color_units).toBe(2); // SP-002
    expect(summary.attention_lines).toBe(4); // SP-002, SP-004, TT-003, TT-004
  });

  it('computes accurate product and channel aggregations (COGS, Estimated Revenue, unresolved_cost_lines, unmatched_color_units)', () => {
    const lines: RawSaleLine[] = [
      {
        channel: 'Shopee',
        order_id: 'S1',
        line_key: '3941(ช้าง)|ดำ#1',
        external_line_id: null,
        order_date: '2026-05-01T10:00:00',
        order_status_raw: 'สำเร็จแล้ว',
        seller_sku_raw: '3941(ช้าง)',
        product_name_raw: 'กางเกงช้าง',
        variation_raw: 'ดำ',
        quantity: 2,
        returned_qty: 0,
      },
      {
        channel: 'Shopee',
        order_id: 'S2',
        line_key: '3941(ช้าง)|unknown#1',
        external_line_id: null,
        order_date: '2026-05-01T11:00:00',
        order_status_raw: 'สำเร็จแล้ว',
        seller_sku_raw: '3941(ช้าง)',
        product_name_raw: 'กางเกงช้าง',
        variation_raw: 'ลายพิเศษ',
        quantity: 3,
        returned_qty: 1,
      },
      {
        channel: 'Shopee',
        order_id: 'S3',
        line_key: '4010(ดอก)|ดำ#1',
        external_line_id: null,
        order_date: '2026-05-01T12:00:00',
        order_status_raw: 'สำเร็จแล้ว',
        seller_sku_raw: '4010(ดอก)',
        product_name_raw: 'รุ่นไม่มีต้นทุน',
        variation_raw: 'ดำ',
        quantity: 2,
        returned_qty: 0,
      },
      {
        channel: 'TikTok',
        order_id: 'T1',
        line_key: '3941|ขาว#1',
        external_line_id: 'ext-1',
        order_date: '2026-05-02T09:00:00',
        order_status_raw: 'เสร็จสมบูรณ์',
        seller_sku_raw: '3941',
        product_name_raw: 'กางเกง 3941',
        variation_raw: 'ขาว',
        quantity: 4,
        returned_qty: 1,
      },
      {
        channel: 'TikTok',
        order_id: 'T2',
        line_key: '|ดำ#1',
        external_line_id: 'ext-2',
        order_date: '2026-05-02T10:00:00',
        order_status_raw: 'ยกเลิกแล้ว',
        seller_sku_raw: null,
        product_name_raw: 'ไม่มีรหัส',
        variation_raw: 'ดำ',
        quantity: 5,
        returned_qty: 0,
      },
    ];

    const ctx = createBaseContext();
    const { resolved, summary } = resolveSaleLines(lines, ctx);

    expect(summary.total_lines).toBe(5);
    expect(summary.cancelled_lines).toBe(1);
    expect(summary.active_lines).toBe(4);
    expect(summary.net_units_sold).toBe(9); // 2 + 2 + 2 + 3 + 0
    expect(summary.cogs).toBe(4 * 75 + 3 * 70); // 300 + 210 = 510
    expect(summary.estimated_revenue).toBe(4 * 159 + 2 * 189 + 3 * 149); // 636 + 378 + 447 = 1461
    expect(summary.unresolved_cost_lines).toBe(1);
    expect(summary.unmatched_color_units).toBe(2);

    const byProduct = aggregateByProduct(resolved, ctx.products);
    const p1 = byProduct.find((p) => p.product_id === 1);
    expect(p1).toEqual({
      product_id: 1,
      product_code: '3941',
      pattern: 'ช้าง',
      product_name: 'กางเกงช้าง 3941',
      net_units_sold: 4,
      cogs: 300,
      estimated_revenue: 636,
      unresolved_cost_lines: 0,
      unmatched_color_units: 2,
    });

    const p5 = byProduct.find((p) => p.product_id === 5);
    expect(p5?.unresolved_cost_lines).toBe(1);
    expect(p5?.cogs).toBe(0);
    expect(p5?.estimated_revenue).toBe(378);

    const byChannel = aggregateByChannel(resolved);
    expect(byChannel).toEqual([
      {
        channel: 'Shopee',
        total_lines: 3,
        cancelled_lines: 0,
        active_lines: 3,
        net_units_sold: 6,
        cogs: 300,
        estimated_revenue: 1014,
        unresolved_cost_lines: 1,
        unmatched_color_units: 2,
      },
      {
        channel: 'TikTok',
        total_lines: 2,
        cancelled_lines: 1,
        active_lines: 1,
        net_units_sold: 3,
        cogs: 210,
        estimated_revenue: 447,
        unresolved_cost_lines: 0,
        unmatched_color_units: 0,
      },
    ]);
  });

  it('resolves SKU Aliases with channel-specific precedence over global, and seller_sku over product_name', () => {
    const ctx = createBaseContext({
      skuAliases: [
        // Global seller_sku alias
        { channel: null, match_type: 'seller_sku', raw_value_norm: 'promo-set', product_id: 2 },
        // Shopee-specific seller_sku alias overrides global
        { channel: 'Shopee', match_type: 'seller_sku', raw_value_norm: 'promo-set', product_id: 1 },
        // Global product_name fallback when seller_sku is blank
        { channel: null, match_type: 'product_name', raw_value_norm: 'กางเกงลายพื้นรุ่นพิเศษ', product_id: 3 },
      ],
    });

    const lines: RawSaleLine[] = [
      {
        channel: 'Shopee',
        order_id: 'A1',
        line_key: 'promo-set|ดำ#1',
        external_line_id: null,
        order_date: '2026-05-05T10:00:00',
        order_status_raw: 'สำเร็จแล้ว',
        seller_sku_raw: '  PROMO-SET ',
        product_name_raw: 'กางเกงลายพื้นรุ่นพิเศษ',
        variation_raw: 'ดำ',
        quantity: 1,
        returned_qty: 0,
      },
      {
        channel: 'TikTok',
        order_id: 'A2',
        line_key: 'promo-set|ขาว#1',
        external_line_id: 'tt-a2',
        order_date: '2026-05-05T10:00:00',
        order_status_raw: 'สำเร็จแล้ว',
        seller_sku_raw: 'PROMO-SET',
        product_name_raw: 'กางเกงลายพื้นรุ่นพิเศษ',
        variation_raw: 'ขาว',
        quantity: 1,
        returned_qty: 0,
      },
      {
        channel: 'TikTok',
        order_id: 'A3',
        line_key: '|เขียว#1',
        external_line_id: 'tt-a3',
        order_date: '2026-05-05T10:00:00',
        order_status_raw: 'สำเร็จแล้ว',
        seller_sku_raw: null,
        product_name_raw: ' กางเกงลายพื้นรุ่นพิเศษ ',
        variation_raw: 'เขียว',
        quantity: 2,
        returned_qty: 0,
      },
    ];

    const { resolved } = resolveSaleLines(lines, ctx);

    // Shopee hits channel-specific seller_sku -> product 1 (3941 ช้าง)
    expect(resolved[0].product_id).toBe(1);
    expect(resolved[0].stock_sku_id).toBe(101);
    expect(resolved[0].issues).toEqual([]);

    // TikTok falls back to global seller_sku -> product 2 (3941 (none)), overriding product_name
    expect(resolved[1].product_id).toBe(2);
    expect(resolved[1].stock_sku_id).toBe(201);
    expect(resolved[1].issues).toEqual([]);

    // Blank seller_sku hits product_name alias -> product 3 (3839 พื้น)
    expect(resolved[2].product_id).toBe(3);
    expect(resolved[2].stock_sku_id).toBe(301);
    expect(resolved[2].cogs).toBe(160);
    expect(resolved[2].issues).toEqual([]);
  });

  it('prevents longest-match color collisions in end-to-end resolution', () => {
    const ctx = createBaseContext({
      colors: [...BASE_COLORS, 'เงิน'],
    });

    const lines: RawSaleLine[] = [
      {
        channel: 'Shopee',
        order_id: 'C1',
        line_key: '3941(ช้าง)|สีน้ำเงิน#1',
        external_line_id: null,
        order_date: '2026-05-06T09:00:00',
        order_status_raw: 'สำเร็จแล้ว',
        seller_sku_raw: '3941(ช้าง)',
        product_name_raw: 'กางเกงช้าง',
        variation_raw: 'สีน้ำเงิน',
        quantity: 1,
        returned_qty: 0,
      },
      {
        channel: 'Shopee',
        order_id: 'C2',
        line_key: '3941(ช้าง)|ฟ้าเข้ม#1',
        external_line_id: null,
        order_date: '2026-05-06T09:05:00',
        order_status_raw: 'สำเร็จแล้ว',
        seller_sku_raw: '3941(ช้าง)',
        product_name_raw: 'กางเกงช้าง',
        variation_raw: 'ฟ้าเข้ม',
        quantity: 1,
        returned_qty: 0,
      },
    ];

    const { resolved } = resolveSaleLines(lines, ctx);
    expect(resolved[0].stock_sku_id).toBe(102); // น้ำเงิน
    expect(resolved[0].issues).toEqual([]);
    expect(resolved[1].stock_sku_id).toBe(103); // ฟ้า
    expect(resolved[1].issues).toEqual([]);
  });

  it('excludes all buyer PII keys and values from parsed and resolved outputs (A10)', async () => {
    const piiTokens = [
      'pii_buyer_username_alpha',
      'Somchai TestBuyer',
      '0891234567',
      '99/88 Sukhumvit Road Bangkok',
      'Somsri RecipientBeta',
      '0819876543',
      '123 Silom Road',
      'buyer.secret@example.com',
    ];

    const shopeeBuf = await createWorkbookBuffer('orders', [
      [
        'หมายเลขคำสั่งซื้อ',
        'สถานะการสั่งซื้อ',
        'ชื่อผู้ใช้ (ผู้ซื้อ)',
        'วันที่ทำการสั่งซื้อ',
        'ชื่อสินค้า',
        'เลขอ้างอิง SKU (SKU Reference No.)',
        'ชื่อตัวเลือก',
        'จำนวน',
        'จำนวนที่ส่งคืน',
        'ชื่อผู้รับ',
        'หมายเลขโทรศัพท์',
        'ที่อยู่ในการจัดส่ง',
      ],
      [
        'SP-PII-1',
        'สำเร็จแล้ว',
        'pii_buyer_username_alpha',
        '2026-05-10 12:00',
        'กางเกงช้าง',
        '3941(ช้าง)',
        'ดำ',
        '1',
        '0',
        'Somchai TestBuyer',
        '0891234567',
        '99/88 Sukhumvit Road Bangkok',
      ],
    ]);

    const tiktokBuf = await createWorkbookBuffer('OrderSKUList', [
      [
        'Order ID',
        'Order Status',
        'SKU ID',
        'Seller SKU',
        'Product Name',
        'Variation',
        'Quantity',
        'Sku Quantity of return',
        'Created Time',
        'Buyer Username',
        'Recipient',
        'Phone #',
        'Detail Address',
        'Tax Info - Email',
      ],
      [
        'desc',
        'desc',
        'desc',
        'desc',
        'desc',
        'desc',
        'desc',
        'desc',
        'desc',
        'desc',
        'desc',
        'desc',
        'desc',
        'desc',
      ],
      [
        'TT-PII-1',
        'เสร็จสมบูรณ์',
        '55501',
        '3941(ช้าง)',
        'กางเกงช้าง',
        'น้ำเงิน',
        '1',
        '0',
        '10/05/2026 12:00:00',
        'pii_buyer_username_alpha',
        'Somsri RecipientBeta',
        '0819876543',
        '123 Silom Road',
        'buyer.secret@example.com',
      ],
    ]);

    const parsedShopee = await parseMarketplaceWorkbook('Shopee', shopeeBuf);
    const parsedTikTok = await parseMarketplaceWorkbook('TikTok', tiktokBuf);
    const resolvedAll = resolveSaleLines(
      [...parsedShopee.lines, ...parsedTikTok.lines],
      createBaseContext(),
    );

    const parsedJson = JSON.stringify({ parsedShopee, parsedTikTok });
    const resolvedJson = JSON.stringify(resolvedAll);

    const forbiddenKeys = [
      'buyer',
      'recipient',
      'phone',
      'address',
      'email',
      'ชื่อผู้รับ',
      'หมายเลขโทรศัพท์',
      'ที่อยู่',
      'ชื่อผู้ใช้',
    ];

    for (const token of piiTokens) {
      expect(parsedJson).not.toContain(token);
      expect(resolvedJson).not.toContain(token);
    }
    for (const key of forbiddenKeys) {
      expect(parsedJson.toLowerCase()).not.toContain(key.toLowerCase());
      expect(resolvedJson.toLowerCase()).not.toContain(key.toLowerCase());
    }
  });
});
