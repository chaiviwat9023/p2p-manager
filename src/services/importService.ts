import {
  commitImportApi,
  deleteImportBatch,
  previewImportApi,
  type CommitImportResult,
  type ImportIssueCounts,
} from '../api/client';
import type { EngineSummary } from '../core/engine';
import type {
  MarketplaceChannel,
  RawSaleLine,
  ResolvedSaleLine,
} from '../core/types';

export const MAX_IMPORT_LINES = 2500;

export interface PreviewMarketplaceImportInput {
  channel: MarketplaceChannel;
  buffer: ArrayBuffer | Uint8Array;
  filename: string;
  periodLabel: string;
  affectsStock: boolean;
}

export interface ImportPreviewReport {
  channel: MarketplaceChannel;
  periodLabel: string;
  filename: string;
  affectsStock: boolean;
  totalRows: number;
  cancelledRows: number;
  activeRows: number;
  skippedEmptyRows: number;
  warnings: string[];
  rawLines: RawSaleLine[];
  resolvedLines: ResolvedSaleLine[];
  summary: EngineSummary;
  issueCounts: ImportIssueCounts;
}

export type { CommitImportResult, ImportIssueCounts };

/**
 * Lazily loads `src/core/adapters` (keeping `exceljs` out of the initial bundle),
 * parses a Shopee or TikTok `.xlsx` workbook in browser memory with zero buyer PII,
 * enforces the 2,500-line client cap, and previews resolution via `POST /api/imports/preview`.
 */
export async function previewMarketplaceImport(
  input: PreviewMarketplaceImportInput,
): Promise<ImportPreviewReport> {
  const { parseMarketplaceWorkbook } = await import('../core/adapters');
  const parsed = await parseMarketplaceWorkbook(input.channel, input.buffer);

  if (parsed.lines.length > MAX_IMPORT_LINES) {
    throw new Error(
      `Import file contains ${parsed.lines.length.toLocaleString()} lines, exceeding the maximum of ${MAX_IMPORT_LINES.toLocaleString()} lines per upload. Please split the export by month or period.`,
    );
  }

  const serverPreview = await previewImportApi({
    channel: input.channel,
    period_label: input.periodLabel,
    filename: input.filename,
    affects_stock: input.affectsStock,
    lines: parsed.lines,
  });

  return {
    channel: serverPreview.channel,
    periodLabel: serverPreview.periodLabel || input.periodLabel,
    filename: serverPreview.filename ?? input.filename,
    affectsStock: serverPreview.affectsStock,
    totalRows: serverPreview.totalRows,
    cancelledRows: serverPreview.cancelledRows,
    activeRows: serverPreview.activeRows,
    skippedEmptyRows: parsed.skipped_empty_rows,
    warnings: parsed.warnings,
    rawLines: parsed.lines,
    resolvedLines: serverPreview.resolvedLines,
    summary: serverPreview.summary,
    issueCounts: serverPreview.issueCounts,
  };
}

/**
 * Commits a previewed marketplace import atomically via `POST /api/imports`
 * using only the whitelisted, zero-PII `RawSaleLine[]` array.
 */
export async function commitMarketplaceImport(
  previewReport: ImportPreviewReport,
): Promise<CommitImportResult> {
  if (previewReport.rawLines.length > MAX_IMPORT_LINES) {
    throw new Error(
      `Import batch contains ${previewReport.rawLines.length.toLocaleString()} lines, exceeding the maximum of ${MAX_IMPORT_LINES.toLocaleString()} lines per upload.`,
    );
  }

  return commitImportApi({
    channel: previewReport.channel,
    period_label: previewReport.periodLabel,
    filename: previewReport.filename,
    affects_stock: previewReport.affectsStock,
    source_type: 'xlsx_upload',
    lines: previewReport.rawLines,
  });
}

/**
 * Deletes an Import Batch via `DELETE /api/imports/batches/:id`.
 */
export async function rollbackImportBatch(batchId: number): Promise<void> {
  await deleteImportBatch(batchId);
}
