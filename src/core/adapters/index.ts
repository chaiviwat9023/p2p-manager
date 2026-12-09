import type { CoreParsePreview, MarketplaceChannel } from '../types';
import { parseShopeeWorkbook } from './shopee';
import { parseTikTokWorkbook } from './tiktok';

export { parseShopeeDate, parseTikTokDate } from './dates';
export {
  SHOPEE_OPTIONAL_HEADERS,
  SHOPEE_REQUIRED_HEADERS,
  SHOPEE_SHEET_NAME,
  parseShopeeWorkbook,
} from './shopee';
export {
  TIKTOK_OPTIONAL_HEADERS,
  TIKTOK_REQUIRED_HEADERS,
  TIKTOK_SHEET_NAME,
  parseTikTokWorkbook,
} from './tiktok';
export {
  areWhitelistedCellsBlank,
  buildHeaderColumnMap,
  computeDeterministicLineKey,
  loadXlsxWorkbook,
  parseMarketplaceWorksheet,
  readCellNumber,
  readCellText,
  readNonNegativeInt,
  resolveRequiredColumns,
  unwrapCellValue,
  type MarketplaceSheetConfig,
  type ResolvedRequiredColumns,
} from './helpers';

/**
 * Dispatches workbook parsing to the appropriate marketplace adapter.
 */
export async function parseMarketplaceWorkbook(
  channel: MarketplaceChannel,
  buffer: ArrayBuffer | Uint8Array,
): Promise<CoreParsePreview> {
  switch (channel) {
    case 'Shopee':
      return parseShopeeWorkbook(buffer);
    case 'TikTok':
      return parseTikTokWorkbook(buffer);
    default: {
      const _exhaustive: never = channel;
      return _exhaustive;
    }
  }
}
