import type { CoreParsePreview } from '../types';
import { parseShopeeDate } from './dates';
import {
  parseMarketplaceWorksheet,
  type MarketplaceSheetConfig,
} from './helpers';

export const SHOPEE_SHEET_NAME = 'orders';

export const SHOPEE_REQUIRED_HEADERS = {
  orderId: 'หมายเลขคำสั่งซื้อ',
  orderStatus: 'สถานะการสั่งซื้อ',
  sellerSku: 'เลขอ้างอิง SKU (SKU Reference No.)',
  productName: 'ชื่อสินค้า',
  variation: 'ชื่อตัวเลือก',
  quantity: 'จำนวน',
  returnedQty: 'จำนวนที่ส่งคืน',
} as const;

export const SHOPEE_OPTIONAL_HEADERS = {
  orderDate: 'วันที่ทำการสั่งซื้อ',
} as const;

const SHOPEE_CONFIG: MarketplaceSheetConfig = {
  channel: 'Shopee',
  sheetName: SHOPEE_SHEET_NAME,
  headerRowNumber: 1,
  dataStartRow: 2,
  requiredHeaders: SHOPEE_REQUIRED_HEADERS,
  optionalHeaders: SHOPEE_OPTIONAL_HEADERS,
  parseDate: parseShopeeDate,
};

/**
 * Parses a Shopee `.xlsx` export (`orders` sheet, row 1 Thai headers, data row 2+).
 * Reads only whitelisted columns to ensure zero buyer PII is extracted or retained.
 */
export async function parseShopeeWorkbook(
  buffer: ArrayBuffer | Uint8Array,
): Promise<CoreParsePreview> {
  return parseMarketplaceWorksheet(buffer, SHOPEE_CONFIG);
}
