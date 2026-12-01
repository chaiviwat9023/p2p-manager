import type { CoreParsePreview } from '../types';
import { parseTikTokDate } from './dates';
import {
  parseMarketplaceWorksheet,
  type MarketplaceSheetConfig,
} from './helpers';

export const TIKTOK_SHEET_NAME = 'OrderSKUList';

export const TIKTOK_REQUIRED_HEADERS = {
  orderId: 'Order ID',
  orderStatus: 'Order Status',
  sellerSku: 'Seller SKU',
  productName: 'Product Name',
  variation: 'Variation',
  quantity: 'Quantity',
  returnedQty: 'Sku Quantity of return',
} as const;

export const TIKTOK_OPTIONAL_HEADERS = {
  orderDate: 'Created Time',
  externalLineId: 'SKU ID',
} as const;

const TIKTOK_CONFIG: MarketplaceSheetConfig = {
  channel: 'TikTok',
  sheetName: TIKTOK_SHEET_NAME,
  headerRowNumber: 1,
  // Row 2 in TikTok exports is a field-description row and must be skipped.
  dataStartRow: 3,
  requiredHeaders: TIKTOK_REQUIRED_HEADERS,
  optionalHeaders: TIKTOK_OPTIONAL_HEADERS,
  parseDate: parseTikTokDate,
};

/**
 * Parses a TikTok Shop `.xlsx` export (`OrderSKUList` sheet, row 1 English headers,
 * skipping row 2 field descriptions, data row 3+).
 * Reads only whitelisted columns to ensure zero buyer PII is extracted or retained.
 */
export async function parseTikTokWorkbook(
  buffer: ArrayBuffer | Uint8Array,
): Promise<CoreParsePreview> {
  return parseMarketplaceWorksheet(buffer, TIKTOK_CONFIG);
}
