import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { DbClient } from '../client';
import type {
  BackupResult,
  DbExecuteResult,
  ImportBatchInput,
  ImportBatchResult,
  RestoreResult,
} from '../types';

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const MIGRATION_001_PATH = resolve(
  CURRENT_DIR,
  '../../../src-tauri/migrations/001_init.sql',
);
const MIGRATION_001_SQL = readFileSync(MIGRATION_001_PATH, 'utf-8');

export interface SqliteTestClientSpies {
  backupZipCalls: string[];
  restoreZipCalls: string[];
  saveSkuImageCalls: Array<{ skuId: number; bytes: Uint8Array }>;
  deleteSkuImageCalls: string[];
  savedImages: Map<string, Uint8Array>;
}

export interface CreateSqliteTestDbClientOptions {
  appDataDir?: string;
  onBackupZip?: (destZipPath: string) => Promise<BackupResult> | BackupResult;
  onRestoreZip?: (srcZipPath: string) => Promise<RestoreResult> | RestoreResult;
  onSaveSkuImage?: (
    skuId: number,
    bytes: Uint8Array,
  ) => Promise<string> | string;
  onDeleteSkuImage?: (relPath: string) => Promise<void> | void;
}

export interface SqliteTestDbClient extends DbClient {
  rawDb: DatabaseSync;
  spies: SqliteTestClientSpies;
  close(): void;
}

function toSqlInput(value: unknown): SQLInputValue {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'string') {
    return value;
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  if (Array.isArray(value)) {
    throw new Error('Unsupported SQL parameter type (array)');
  }
  throw new Error(`Unsupported SQL parameter type: ${typeof value}`);
}

function toFlagInt(value: number | boolean | undefined, defaultValue: 0 | 1): 0 | 1 {
  if (value === undefined) return defaultValue;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === 0 || value === 1) return value;
  throw new Error(`Flag integer must be 0 or 1, received ${String(value)}`);
}

function cloneRow<T>(row: Record<string, unknown>): T {
  return { ...row } as T;
}

/**
 * Creates a test-only `DbClient` backed by Node 24's built-in `node:sqlite` (`DatabaseSync`),
 * initialized with `src-tauri/migrations/001_init.sql` and mirroring `src-tauri/src/db.rs`.
 */
export function createSqliteTestDbClient(
  options: CreateSqliteTestDbClientOptions = {},
): SqliteTestDbClient {
  const rawDb = new DatabaseSync(':memory:');
  rawDb.exec('PRAGMA foreign_keys = ON;');
  rawDb.exec(MIGRATION_001_SQL);

  const appDataDir = options.appDataDir ?? '/mock/p2p-manager-data';

  const spies: SqliteTestClientSpies = {
    backupZipCalls: [],
    restoreZipCalls: [],
    saveSkuImageCalls: [],
    deleteSkuImageCalls: [],
    savedImages: new Map<string, Uint8Array>(),
  };

  const insertBatchStmt = rawDb.prepare(`
    INSERT INTO import_batches (
      source_type,
      channel,
      period_label,
      filename,
      affects_stock,
      row_count,
      imported_at
    )
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, COALESCE(?7, datetime('now')))
    RETURNING id
  `);

  const upsertLineStmt = rawDb.prepare(`
    INSERT INTO sale_lines (
      created_batch_id,
      last_batch_id,
      channel,
      order_id,
      line_key,
      external_line_id,
      order_date,
      order_status_raw,
      is_cancelled,
      seller_sku_raw,
      product_name_raw,
      variation_raw,
      parsed_code,
      parsed_pattern,
      quantity,
      returned_qty,
      net_quantity,
      product_id,
      stock_sku_id,
      unit_cost_snapshot,
      manual_product_override,
      manual_color_override,
      net_revenue,
      platform_fees,
      currency
    )
    VALUES (
      ?1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
      ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24
    )
    ON CONFLICT(channel, order_id, line_key) DO UPDATE SET
      last_batch_id = excluded.last_batch_id,
      external_line_id = COALESCE(excluded.external_line_id, sale_lines.external_line_id),
      order_date = excluded.order_date,
      order_status_raw = excluded.order_status_raw,
      is_cancelled = excluded.is_cancelled,
      seller_sku_raw = excluded.seller_sku_raw,
      product_name_raw = excluded.product_name_raw,
      variation_raw = excluded.variation_raw,
      parsed_code = excluded.parsed_code,
      parsed_pattern = excluded.parsed_pattern,
      quantity = excluded.quantity,
      returned_qty = excluded.returned_qty,
      net_quantity = excluded.net_quantity,
      product_id = CASE
        WHEN sale_lines.manual_product_override = 1 THEN sale_lines.product_id
        ELSE excluded.product_id
      END,
      unit_cost_snapshot = CASE
        WHEN sale_lines.manual_product_override = 1 THEN sale_lines.unit_cost_snapshot
        ELSE excluded.unit_cost_snapshot
      END,
      stock_sku_id = CASE
        WHEN sale_lines.manual_color_override = 1 THEN sale_lines.stock_sku_id
        ELSE excluded.stock_sku_id
      END,
      manual_product_override = sale_lines.manual_product_override,
      manual_color_override = sale_lines.manual_color_override,
      net_revenue = COALESCE(excluded.net_revenue, sale_lines.net_revenue),
      platform_fees = COALESCE(excluded.platform_fees, sale_lines.platform_fees),
      currency = excluded.currency,
      updated_at = datetime('now')
    RETURNING (created_batch_id = ?1) AS was_inserted
  `);

  return {
    rawDb,
    spies,
    close(): void {
      rawDb.close();
    },

    async select<T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T[]> {
      const stmt = rawDb.prepare(sql);
      const bound = params.map(toSqlInput);
      const rows = stmt.all(...bound) as Record<string, unknown>[];
      return rows.map((row) => cloneRow<T>(row));
    },

    async execute(sql: string, params: unknown[] = []): Promise<DbExecuteResult> {
      const stmt = rawDb.prepare(sql);
      const bound = params.map(toSqlInput);
      const result = stmt.run(...bound);
      return {
        rows_affected: Number(result.changes),
        last_insert_rowid: Number(result.lastInsertRowid),
      };
    },

    async importBatchTx(input: ImportBatchInput): Promise<ImportBatchResult> {
      const sourceType = input.source_type ?? 'xlsx_upload';
      const affectsStock = toFlagInt(input.affects_stock, 1);
      const rowCount = input.lines.length;

      rawDb.exec('BEGIN IMMEDIATE;');
      try {
        const batchRow = insertBatchStmt.get(
          sourceType,
          input.channel,
          input.period_label,
          input.filename ?? null,
          affectsStock,
          rowCount,
          input.imported_at ?? null,
        ) as { id: number | bigint } | undefined;

        if (!batchRow) {
          throw new Error('Failed to insert import_batch');
        }
        const batchId = Number(batchRow.id);

        let insertedCount = 0;
        let updatedCount = 0;

        for (const line of input.lines) {
          const upsertRow = upsertLineStmt.get(
            batchId,
            input.channel,
            line.order_id,
            line.line_key,
            line.external_line_id ?? null,
            line.order_date ?? null,
            line.order_status_raw,
            toFlagInt(line.is_cancelled, 0),
            line.seller_sku_raw ?? null,
            line.product_name_raw,
            line.variation_raw ?? null,
            line.parsed_code ?? null,
            line.parsed_pattern || '(none)',
            line.quantity,
            line.returned_qty ?? 0,
            line.net_quantity,
            line.product_id ?? null,
            line.stock_sku_id ?? null,
            line.unit_cost_snapshot ?? null,
            toFlagInt(line.manual_product_override, 0),
            toFlagInt(line.manual_color_override, 0),
            line.net_revenue ?? null,
            line.platform_fees ?? null,
            line.currency ?? 'THB',
          ) as { was_inserted: number | bigint } | undefined;

          if (!upsertRow) {
            throw new Error(
              `Failed to upsert sale_line (${line.order_id}, ${line.line_key})`,
            );
          }

          if (Number(upsertRow.was_inserted) === 1) {
            insertedCount += 1;
          } else {
            updatedCount += 1;
          }
        }

        rawDb.exec('COMMIT;');
        return {
          batch_id: batchId,
          row_count: rowCount,
          inserted_count: insertedCount,
          updated_count: updatedCount,
        };
      } catch (error) {
        try {
          rawDb.exec('ROLLBACK;');
        } catch {
          // Ignore rollback failure if transaction was already closed by SQLite
        }
        throw error;
      }
    },

    async backupZip(destZipPath: string): Promise<BackupResult> {
      spies.backupZipCalls.push(destZipPath);
      if (options.onBackupZip) {
        return options.onBackupZip(destZipPath);
      }
      return {
        dest_zip_path: destZipPath,
        manifest: {
          schema_version: 1,
          exported_at: '2026-05-31T12:00:00Z',
        },
        image_count: spies.savedImages.size,
      };
    },

    async restoreZip(srcZipPath: string): Promise<RestoreResult> {
      spies.restoreZipCalls.push(srcZipPath);
      if (options.onRestoreZip) {
        return options.onRestoreZip(srcZipPath);
      }
      return {
        manifest: {
          schema_version: 1,
          exported_at: '2026-05-31T12:00:00Z',
        },
        restored_image_count: spies.savedImages.size,
      };
    },

    async saveSkuImage(
      skuId: number,
      bytes: number[] | Uint8Array,
    ): Promise<string> {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      spies.saveSkuImageCalls.push({ skuId, bytes: u8 });
      if (options.onSaveSkuImage) {
        return options.onSaveSkuImage(skuId, u8);
      }
      const relPath = `images/sku_${skuId}.webp`;
      spies.savedImages.set(relPath, u8);
      return relPath;
    },

    async deleteSkuImage(relPath: string): Promise<void> {
      spies.deleteSkuImageCalls.push(relPath);
      if (options.onDeleteSkuImage) {
        await options.onDeleteSkuImage(relPath);
        return;
      }
      spies.savedImages.delete(relPath);
    },

    async getAppDataDir(): Promise<string> {
      return appDataDir;
    },
  };
}
