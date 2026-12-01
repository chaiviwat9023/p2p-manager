import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  parseMarketplaceWorkbook,
  parseShopeeDate,
  parseShopeeWorkbook,
  parseTikTokDate,
  parseTikTokWorkbook,
  readCellNumber,
  readCellText,
} from './index';

async function buildWorkbookBuffer(
  sheetName: string,
  rows: unknown[][],
  asArrayBuffer = false,
): Promise<ArrayBuffer | Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  for (const row of rows) {
    ws.addRow(row);
  }
  const raw = await wb.xlsx.writeBuffer();
  const u8 = new Uint8Array(raw);
  if (asArrayBuffer) {
    return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  }
  return u8;
}

describe('adapter date parsers', () => {
  it('parses Shopee timestamps including YYYY-MM-DD HH:mm, HH:mm:ss, and Date objects', () => {
    expect(parseShopeeDate('2026-05-01 18:35')).toBe('2026-05-01T18:35:00');
    expect(parseShopeeDate('2026-05-01 18:35:42')).toBe('2026-05-01T18:35:42');
    expect(parseShopeeDate(' 2026-05-31T09:05:00 ')).toBe('2026-05-31T09:05:00');
    expect(parseShopeeDate(new Date(Date.UTC(2026, 4, 1, 18, 35, 0)))).toBe(
      '2026-05-01T18:35:00',
    );
    expect(parseShopeeDate('2026-13-01 10:00')).toBeNull();
    expect(parseShopeeDate('01/05/2026 07:59:10')).toBeNull();
    expect(parseShopeeDate('')).toBeNull();
    expect(parseShopeeDate(null)).toBeNull();
  });

  it('parses TikTok timestamps explicitly as DD/MM/YYYY (day-first)', () => {
    expect(parseTikTokDate('01/05/2026 07:59:10')).toBe('2026-05-01T07:59:10');
    expect(parseTikTokDate('15/05/2026 14:20')).toBe('2026-05-15T14:20:00');
    expect(parseTikTokDate('5/5/2026 7:05:09')).toBe('2026-05-05T07:05:09');
    expect(parseTikTokDate(new Date(Date.UTC(2026, 4, 1, 7, 59, 10)))).toBe(
      '2026-05-01T07:59:10',
    );
    expect(parseTikTokDate('31/02/2026 10:00:00')).toBeNull();
    expect(parseTikTokDate('01/13/2026 10:00:00')).toBeNull();
    expect(parseTikTokDate(undefined)).toBeNull();
  });
});

describe('excel cell helpers', () => {
  it('unwraps richText, formula results, and numeric strings defensively', () => {
    expect(
      readCellText({ richText: [{ text: ' 3941 ' }, { text: '(ช้าง)' }] }),
    ).toBe('3941 (ช้าง)');
    expect(readCellText({ formula: 'A1', result: 'ORD-001' })).toBe('ORD-001');
    expect(readCellNumber('1,250')).toBe(1250);
    expect(readCellNumber('abc', 0)).toBe(0);
    expect(readCellNumber({ formula: '1+2', result: 3 })).toBe(3);
  });
});

describe('parseShopeeWorkbook', () => {
  it('parses whitelisted Shopee columns, ignores PII and blank rows, and computes deterministic line_key', async () => {
    const buffer = await buildWorkbookBuffer(
      'orders',
      [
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
          'SP-1001',
          'สำเร็จแล้ว',
          'synthetic_buyer_pii',
          '2026-05-01 18:35',
          'กางเกงช้าง',
          '3941(ช้าง)',
          'ดำ',
          '2',
          '0',
          'Synthetic Recipient',
          '0800000000',
          'Synthetic Address',
        ],
        [
          'SP-1001',
          'ผู้ซื้อได้รับสินค้าแล้ว โปรดทราบว่าผู้ซื้อสามารถยื่นคำขอคืนเงิน/คืนสินค้าได้จนถึง 2026-06-07',
          'synthetic_buyer_pii',
          '2026-05-01 18:35',
          'กางเกงช้าง',
          ' 3941(ช้าง) ',
          ' ดำ ',
          '3',
          '1',
          'Synthetic Recipient',
          '0800000000',
          'Synthetic Address',
        ],
        [
          'SP-1002',
          'ยกเลิกแล้ว',
          'synthetic_buyer_2',
          '2026-05-02 09:10',
          'กางเกงช้าง',
          null,
          'แดง',
          1,
          0,
          'Synthetic Recipient 2',
          '0811111111',
          'Synthetic Address 2',
        ],
        [null, null, 'only_pii_should_be_ignored', null, null, null, null, null, null, null, null, null],
      ],
      true,
    );

    const preview = await parseMarketplaceWorkbook('Shopee', buffer);
    expect(preview.channel).toBe('Shopee');
    expect(preview.total_rows).toBe(3);
    expect(preview.cancelled_rows).toBe(1);
    expect(preview.active_rows).toBe(2);
    expect(preview.skipped_empty_rows).toBe(1);
    expect(preview.warnings).toEqual([]);

    expect(preview.lines[0]).toEqual({
      channel: 'Shopee',
      order_id: 'SP-1001',
      line_key: '3941(ช้าง)|ดำ#1',
      external_line_id: null,
      order_date: '2026-05-01T18:35:00',
      order_status_raw: 'สำเร็จแล้ว',
      seller_sku_raw: '3941(ช้าง)',
      product_name_raw: 'กางเกงช้าง',
      variation_raw: 'ดำ',
      quantity: 2,
      returned_qty: 0,
    });

    expect(preview.lines[1].line_key).toBe('3941(ช้าง)|ดำ#2');
    expect(preview.lines[1].quantity).toBe(3);
    expect(preview.lines[1].returned_qty).toBe(1);

    expect(preview.lines[2].line_key).toBe('|แดง#1');
    expect(preview.lines[2].seller_sku_raw).toBeNull();

    const serialized = JSON.stringify(preview);
    expect(serialized).not.toContain('synthetic_buyer_pii');
    expect(serialized).not.toContain('Synthetic Recipient');
    expect(serialized).not.toContain('0800000000');
    expect(serialized).not.toContain('Synthetic Address');
  });

  it('throws descriptive error when orders sheet or required headers are missing', async () => {
    const wrongSheet = await buildWorkbookBuffer('wrong_sheet', [['หมายเลขคำสั่งซื้อ']]);
    await expect(parseShopeeWorkbook(wrongSheet)).rejects.toThrow(
      'Invalid Shopee workbook: missing required worksheet "orders".',
    );

    const missingCols = await buildWorkbookBuffer('orders', [
      ['หมายเลขคำสั่งซื้อ', 'สถานะการสั่งซื้อ'],
    ]);
    await expect(parseShopeeWorkbook(missingCols)).rejects.toThrow(
      /Invalid Shopee workbook: missing required column\(s\) in sheet "orders":/,
    );
  });
});

describe('parseTikTokWorkbook', () => {
  it('skips row 2 description row, parses DD/MM/YYYY Created Time, maps SKU ID, and ignores PII', async () => {
    const buffer = await buildWorkbookBuffer('OrderSKUList', [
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
        'Platform unique order ID.',
        'Current order status.',
        'Unique SKU identifier.',
        'Merchant SKU.',
        'Listing title.',
        'Color variation.',
        'Ordered qty.',
        'Returned qty.',
        'Order creation timestamp.',
        'Buyer handle.',
        'Recipient name.',
        'Phone number.',
        'Street address.',
        'Tax email.',
      ],
      [
        'TT-2001',
        'เสร็จสมบูรณ์',
        '1735009386471654408',
        '3839(ช้าง)',
        'กางเกงลายช้าง',
        'น้ำเงิน',
        '2',
        '0',
        '01/05/2026 07:59:10',
        'tt_buyer_pii',
        'TT Recipient',
        '0899999999',
        'TT Address',
        'pii@example.com',
      ],
      [
        'TT-2002',
        'ยกเลิกแล้ว',
        '1735009386471654409',
        '3839 (ช้าง)',
        'กางเกงลายช้าง',
        'ฟ้า',
        '1',
        '1',
        '14/05/2026 21:05:00',
        'tt_buyer_pii_2',
        'TT Recipient 2',
        '0888888888',
        'TT Address 2',
        'pii2@example.com',
      ],
    ]);

    const preview = await parseMarketplaceWorkbook('TikTok', buffer);
    expect(preview.channel).toBe('TikTok');
    expect(preview.total_rows).toBe(2);
    expect(preview.cancelled_rows).toBe(1);
    expect(preview.active_rows).toBe(1);
    expect(preview.skipped_empty_rows).toBe(0);
    expect(preview.warnings).toEqual([]);

    expect(preview.lines[0]).toEqual({
      channel: 'TikTok',
      order_id: 'TT-2001',
      line_key: '3839(ช้าง)|น้ำเงิน#1',
      external_line_id: '1735009386471654408',
      order_date: '2026-05-01T07:59:10',
      order_status_raw: 'เสร็จสมบูรณ์',
      seller_sku_raw: '3839(ช้าง)',
      product_name_raw: 'กางเกงลายช้าง',
      variation_raw: 'น้ำเงิน',
      quantity: 2,
      returned_qty: 0,
    });

    expect(preview.lines[1].order_date).toBe('2026-05-14T21:05:00');
    expect(preview.lines[1].returned_qty).toBe(1);

    const serialized = JSON.stringify(preview);
    expect(serialized).not.toContain('Platform unique order ID.');
    expect(serialized).not.toContain('tt_buyer_pii');
    expect(serialized).not.toContain('TT Recipient');
    expect(serialized).not.toContain('0899999999');
    expect(serialized).not.toContain('pii@example.com');
  });

  it('handles missing optional columns (SKU ID, Created Time) and throws on missing OrderSKUList sheet', async () => {
    const missingSheet = await buildWorkbookBuffer('Sheet1', [['Order ID']]);
    await expect(parseTikTokWorkbook(missingSheet)).rejects.toThrow(
      'Invalid TikTok workbook: missing required worksheet "OrderSKUList".',
    );

    const minimal = await buildWorkbookBuffer('OrderSKUList', [
      [
        'Order ID',
        'Order Status',
        'Seller SKU',
        'Product Name',
        'Variation',
        'Quantity',
        'Sku Quantity of return',
      ],
      ['desc', 'desc', 'desc', 'desc', 'desc', 'desc', 'desc'],
      ['TT-3001', 'จัดส่งแล้ว', '3941', 'กางเกง', 'ขาว', 1, 0],
    ]);
    const preview = await parseTikTokWorkbook(minimal);
    expect(preview.lines[0].order_date).toBeNull();
    expect(preview.lines[0].external_line_id).toBeNull();
  });
});
