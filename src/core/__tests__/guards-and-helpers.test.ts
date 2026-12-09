import { describe, expect, it } from 'vitest';
import {
  resolveRequiredColumns,
  unwrapCellValue,
  type MarketplaceSheetConfig,
} from '../adapters/helpers';
import { isMarketplaceChannel, isSkuAliasMatchType } from '../types';

const SAMPLE_REQUIRED_HEADERS: MarketplaceSheetConfig['requiredHeaders'] = {
  orderId: 'Order ID',
  orderStatus: 'Order Status',
  sellerSku: 'Seller SKU',
  productName: 'Product Name',
  variation: 'Variation',
  quantity: 'Quantity',
  returnedQty: 'Returned Qty',
};

describe('isMarketplaceChannel', () => {
  it('accepts Shopee and TikTok', () => {
    expect(isMarketplaceChannel('Shopee')).toBe(true);
    expect(isMarketplaceChannel('TikTok')).toBe(true);
  });

  it('rejects unknown, empty, or wrong-case channel strings', () => {
    expect(isMarketplaceChannel('')).toBe(false);
    expect(isMarketplaceChannel('shopee')).toBe(false);
    expect(isMarketplaceChannel('tiktok')).toBe(false);
    expect(isMarketplaceChannel('Lazada')).toBe(false);
    expect(isMarketplaceChannel('Manual')).toBe(false);
  });
});

describe('isSkuAliasMatchType', () => {
  it('accepts seller_sku and product_name', () => {
    expect(isSkuAliasMatchType('seller_sku')).toBe(true);
    expect(isSkuAliasMatchType('product_name')).toBe(true);
  });

  it('rejects unknown, empty, or wrong-case match types', () => {
    expect(isSkuAliasMatchType('')).toBe(false);
    expect(isSkuAliasMatchType('SELLER_SKU')).toBe(false);
    expect(isSkuAliasMatchType('variation')).toBe(false);
    expect(isSkuAliasMatchType('sku_code')).toBe(false);
  });
});

describe('resolveRequiredColumns', () => {
  it('returns typed 1-based column indices when all required headers are present', () => {
    const headerMap = new Map<string, number>([
      ['Order ID', 1],
      ['Order Status', 2],
      ['Seller SKU', 5],
      ['Product Name', 6],
      ['Variation', 7],
      ['Quantity', 8],
      ['Returned Qty', 9],
    ]);

    expect(
      resolveRequiredColumns(headerMap, SAMPLE_REQUIRED_HEADERS, 'orders', 'Shopee'),
    ).toEqual({
      orderId: 1,
      orderStatus: 2,
      sellerSku: 5,
      productName: 6,
      variation: 7,
      quantity: 8,
      returnedQty: 9,
    });
  });

  it('throws a formatted error naming channel, sheet, and every missing column', () => {
    const headerMap = new Map<string, number>([
      ['Order ID', 1],
      ['Order Status', 2],
      ['Product Name', 4],
      ['Quantity', 6],
    ]);

    expect(() =>
      resolveRequiredColumns(headerMap, SAMPLE_REQUIRED_HEADERS, 'OrderSKUList', 'TikTok'),
    ).toThrow(
      'Invalid TikTok workbook: missing required column(s) in sheet "OrderSKUList": Seller SKU, Variation, Returned Qty',
    );
  });
});

describe('unwrapCellValue', () => {
  it('unwraps error, richText, formula result, and hyperlink text objects without casts', () => {
    expect(unwrapCellValue({ error: '#N/A' })).toBeNull();
    expect(
      unwrapCellValue({
        richText: [{ text: 'SKU-' }, { text: 101 }, { other: 'ignored' }],
      }),
    ).toBe('SKU-101');
    expect(unwrapCellValue({ formula: 'A1+B1', result: 42 })).toBe(42);
    expect(unwrapCellValue({ formula: 'A1', result: undefined })).toBeNull();
    expect(unwrapCellValue({ text: 'link label', hyperlink: 'https://example.com' })).toBe(
      'link label',
    );
    const d = new Date('2026-01-01T00:00:00Z');
    expect(unwrapCellValue(d)).toBe(d);
    expect(unwrapCellValue(null)).toBeNull();
  });
});
