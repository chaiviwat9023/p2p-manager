import ExcelJS from 'exceljs';
import type {
  CoreParsePreview,
  MarketplaceChannel,
  RawSaleLine,
} from '../types';

const CANCELLED_STATUS_LITERAL = 'ยกเลิกแล้ว';

export interface MarketplaceSheetConfig {
  channel: MarketplaceChannel;
  sheetName: string;
  headerRowNumber: number;
  dataStartRow: number;
  requiredHeaders: {
    orderId: string;
    orderStatus: string;
    sellerSku: string;
    productName: string;
    variation: string;
    quantity: string;
    returnedQty: string;
  };
  optionalHeaders: {
    orderDate?: string;
    externalLineId?: string;
  };
  parseDate: (raw: unknown) => string | null;
}

/**
 * Unwraps ExcelJS rich-text, hyperlink, formula result, and error cell wrappers
 * into their underlying primitive or `Date` value.
 */
export function unwrapCellValue(value: unknown): unknown {
  if (value == null) return null;
  if (value instanceof Date) return value;

  if (typeof value === 'object') {
    if ('error' in value) {
      return null;
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText
        .map((segment) =>
          segment && typeof segment === 'object' && 'text' in segment
            ? String(segment.text ?? '')
            : '',
        )
        .join('');
    }
    if ('result' in value) {
      return value.result === undefined ? null : unwrapCellValue(value.result);
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
  }

  return value;
}

/**
 * Extracts trimmed non-empty text from an ExcelJS cell value, or `null` when empty.
 */
export function readCellText(value: unknown): string | null {
  const unwrapped = unwrapCellValue(value);
  if (unwrapped == null) return null;

  if (typeof unwrapped === 'string') {
    const trimmed = unwrapped.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof unwrapped === 'number') {
    return Number.isFinite(unwrapped) ? String(unwrapped) : null;
  }
  if (typeof unwrapped === 'boolean') {
    return unwrapped ? 'true' : 'false';
  }
  if (unwrapped instanceof Date) {
    return Number.isNaN(unwrapped.getTime()) ? null : unwrapped.toISOString();
  }

  const text = String(unwrapped).trim();
  return text.length > 0 ? text : null;
}

/**
 * Defensively coerces an ExcelJS cell value (number or numeric string, e.g. `"1,200"`)
 * into a finite number, returning `fallback` when missing or non-numeric.
 */
export function readCellNumber(value: unknown, fallback = 0): number {
  const unwrapped = unwrapCellValue(value);
  if (unwrapped == null || typeof unwrapped === 'boolean') {
    return fallback;
  }
  if (typeof unwrapped === 'number') {
    return Number.isFinite(unwrapped) ? unwrapped : fallback;
  }
  if (typeof unwrapped === 'string') {
    const cleaned = unwrapped.replace(/,/g, '').trim();
    if (!cleaned) return fallback;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

/**
 * Coerces an ExcelJS cell value into a non-negative integer for `quantity` / `returned_qty`.
 */
export function readNonNegativeInt(
  value: unknown,
  fallback = 0,
): { value: number; wasInvalid: boolean } {
  const unwrapped = unwrapCellValue(value);
  if (unwrapped == null) {
    return { value: fallback, wasInvalid: false };
  }
  if (typeof unwrapped === 'string' && unwrapped.trim() === '') {
    return { value: fallback, wasInvalid: false };
  }

  const numeric = readCellNumber(unwrapped, Number.NaN);
  if (!Number.isFinite(numeric) || numeric < 0) {
    return { value: fallback, wasInvalid: true };
  }
  return { value: Math.trunc(numeric), wasInvalid: false };
}

/**
 * Loads an `.xlsx` workbook from an `ArrayBuffer` or `Uint8Array` without Node `fs` APIs.
 */
export async function loadXlsxWorkbook(
  buffer: ArrayBuffer | Uint8Array,
): Promise<ExcelJS.Workbook> {
  if (buffer.byteLength === 0) {
    throw new Error('Cannot parse empty workbook buffer.');
  }
  const workbook = new ExcelJS.Workbook();
  const payload = buffer instanceof ArrayBuffer ? buffer : buffer.slice().buffer;
  await workbook.xlsx.load(payload);
  return workbook;
}

/**
 * Maps trimmed header names from a worksheet header row to 1-based column indices.
 */
export function buildHeaderColumnMap(headerRow: ExcelJS.Row): Map<string, number> {
  const map = new Map<string, number>();
  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const rawText = readCellText(cell.value);
    if (!rawText) return;
    const normalizedHeader = rawText.replace(/^\uFEFF/, '').trim();
    if (normalizedHeader && !map.has(normalizedHeader)) {
      map.set(normalizedHeader, colNumber);
    }
  });
  return map;
}

export interface ResolvedRequiredColumns {
  orderId: number;
  orderStatus: number;
  sellerSku: number;
  productName: number;
  variation: number;
  quantity: number;
  returnedQty: number;
}

/**
 * Resolves all required column headers to their 1-based column indices,
 * throwing a descriptive error if any required header is missing.
 */
export function resolveRequiredColumns(
  headerMap: Map<string, number>,
  requiredHeaders: MarketplaceSheetConfig['requiredHeaders'],
  sheetName: string,
  channel: MarketplaceChannel,
): ResolvedRequiredColumns {
  const orderId = headerMap.get(requiredHeaders.orderId);
  const orderStatus = headerMap.get(requiredHeaders.orderStatus);
  const sellerSku = headerMap.get(requiredHeaders.sellerSku);
  const productName = headerMap.get(requiredHeaders.productName);
  const variation = headerMap.get(requiredHeaders.variation);
  const quantity = headerMap.get(requiredHeaders.quantity);
  const returnedQty = headerMap.get(requiredHeaders.returnedQty);

  const missing: string[] = [];
  if (orderId === undefined) missing.push(requiredHeaders.orderId);
  if (orderStatus === undefined) missing.push(requiredHeaders.orderStatus);
  if (sellerSku === undefined) missing.push(requiredHeaders.sellerSku);
  if (productName === undefined) missing.push(requiredHeaders.productName);
  if (variation === undefined) missing.push(requiredHeaders.variation);
  if (quantity === undefined) missing.push(requiredHeaders.quantity);
  if (returnedQty === undefined) missing.push(requiredHeaders.returnedQty);

  if (
    orderId === undefined ||
    orderStatus === undefined ||
    sellerSku === undefined ||
    productName === undefined ||
    variation === undefined ||
    quantity === undefined ||
    returnedQty === undefined
  ) {
    throw new Error(
      `Invalid ${channel} workbook: missing required column(s) in sheet "${sheetName}": ${missing.join(', ')}`,
    );
  }

  return {
    orderId,
    orderStatus,
    sellerSku,
    productName,
    variation,
    quantity,
    returnedQty,
  };
}

/**
 * Checks whether all whitelisted columns in a row are empty/null so blank rows
 * are skipped without ever reading non-whitelisted (potentially PII) columns.
 */
export function areWhitelistedCellsBlank(
  row: ExcelJS.Row,
  columnIndices: readonly number[],
): boolean {
  for (const colIdx of columnIndices) {
    if (readCellText(row.getCell(colIdx).value) !== null) {
      return false;
    }
  }
  return true;
}

function normalizeKeyPart(value: string | null): string {
  return (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Computes a deterministic per-order `line_key` (`${normKey}#${occurrence}`)
 * where `normKey` is `${norm(seller_sku)}|${norm(variation_raw)}`.
 */
export function computeDeterministicLineKey(
  orderId: string,
  sellerSkuRaw: string | null,
  variationRaw: string | null,
  countersByOrder: Map<string, Map<string, number>>,
): string {
  const normKey = `${normalizeKeyPart(sellerSkuRaw)}|${normalizeKeyPart(variationRaw)}`;
  let orderCounters = countersByOrder.get(orderId);
  if (!orderCounters) {
    orderCounters = new Map<string, number>();
    countersByOrder.set(orderId, orderCounters);
  }
  const occurrence = (orderCounters.get(normKey) ?? 0) + 1;
  orderCounters.set(normKey, occurrence);
  return `${normKey}#${occurrence}`;
}

/**
 * Shared whitelisted-column parser for Shopee and TikTok `.xlsx` order exports.
 * Reads only the configured column indices to uphold the zero-PII privacy rule.
 */
export async function parseMarketplaceWorksheet(
  buffer: ArrayBuffer | Uint8Array,
  config: MarketplaceSheetConfig,
): Promise<CoreParsePreview> {
  const workbook = await loadXlsxWorkbook(buffer);
  const worksheet = workbook.getWorksheet(config.sheetName);
  if (!worksheet) {
    throw new Error(
      `Invalid ${config.channel} workbook: missing required worksheet "${config.sheetName}".`,
    );
  }

  const headerRow = worksheet.getRow(config.headerRowNumber);
  const headerMap = buildHeaderColumnMap(headerRow);
  const req = config.requiredHeaders;

  const {
    orderId: orderIdCol,
    orderStatus: orderStatusCol,
    sellerSku: sellerSkuCol,
    productName: productNameCol,
    variation: variationCol,
    quantity: quantityCol,
    returnedQty: returnedQtyCol,
  } = resolveRequiredColumns(headerMap, req, config.sheetName, config.channel);

  const orderDateCol = config.optionalHeaders.orderDate
    ? headerMap.get(config.optionalHeaders.orderDate)
    : undefined;
  const externalLineIdCol = config.optionalHeaders.externalLineId
    ? headerMap.get(config.optionalHeaders.externalLineId)
    : undefined;

  const whitelistedCols: number[] = [
    orderIdCol,
    orderStatusCol,
    sellerSkuCol,
    productNameCol,
    variationCol,
    quantityCol,
    returnedQtyCol,
  ];
  if (orderDateCol !== undefined) whitelistedCols.push(orderDateCol);
  if (externalLineIdCol !== undefined) whitelistedCols.push(externalLineIdCol);

  const lines: RawSaleLine[] = [];
  const warnings: string[] = [];
  const countersByOrder = new Map<string, Map<string, number>>();
  let skippedEmptyRows = 0;
  let cancelledRows = 0;

  for (let rowNum = config.dataStartRow; rowNum <= worksheet.rowCount; rowNum++) {
    const row = worksheet.getRow(rowNum);
    if (areWhitelistedCellsBlank(row, whitelistedCols)) {
      skippedEmptyRows++;
      continue;
    }

    const orderId = readCellText(row.getCell(orderIdCol).value);
    if (!orderId) {
      warnings.push(
        `Row ${rowNum}: skipped non-empty row with missing ${req.orderId}.`,
      );
      continue;
    }

    const orderStatusRaw = readCellText(row.getCell(orderStatusCol).value) ?? '';
    const sellerSkuRaw = readCellText(row.getCell(sellerSkuCol).value);
    const productNameRaw = readCellText(row.getCell(productNameCol).value) ?? '';
    const variationRaw = readCellText(row.getCell(variationCol).value);

    const qtyParsed = readNonNegativeInt(row.getCell(quantityCol).value, 0);
    if (qtyParsed.wasInvalid) {
      warnings.push(
        `Row ${rowNum}: invalid ${req.quantity} coerced to 0.`,
      );
    }

    const returnedParsed = readNonNegativeInt(row.getCell(returnedQtyCol).value, 0);
    if (returnedParsed.wasInvalid) {
      warnings.push(
        `Row ${rowNum}: invalid ${req.returnedQty} coerced to 0.`,
      );
    }

    let orderDate: string | null = null;
    if (orderDateCol !== undefined) {
      const rawDateValue = unwrapCellValue(row.getCell(orderDateCol).value);
      orderDate = config.parseDate(rawDateValue);
      if (rawDateValue != null && readCellText(rawDateValue) !== null && orderDate === null) {
        warnings.push(
          `Row ${rowNum}: unparseable ${config.optionalHeaders.orderDate} ignored.`,
        );
      }
    }

    const externalLineId =
      externalLineIdCol !== undefined
        ? readCellText(row.getCell(externalLineIdCol).value)
        : null;

    const lineKey = computeDeterministicLineKey(
      orderId,
      sellerSkuRaw,
      variationRaw,
      countersByOrder,
    );

    if (orderStatusRaw.trim() === CANCELLED_STATUS_LITERAL) {
      cancelledRows++;
    }

    lines.push({
      channel: config.channel,
      order_id: orderId,
      line_key: lineKey,
      external_line_id: externalLineId,
      order_date: orderDate,
      order_status_raw: orderStatusRaw,
      seller_sku_raw: sellerSkuRaw,
      product_name_raw: productNameRaw,
      variation_raw: variationRaw,
      quantity: qtyParsed.value,
      returned_qty: returnedParsed.value,
    });
  }

  const totalRows = lines.length;
  return {
    channel: config.channel,
    total_rows: totalRows,
    cancelled_rows: cancelledRows,
    active_rows: totalRows - cancelledRows,
    lines,
    skipped_empty_rows: skippedEmptyRows,
    warnings,
  };
}
