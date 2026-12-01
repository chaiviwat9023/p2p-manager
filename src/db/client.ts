import { invoke } from '@tauri-apps/api/core';
import type {
  BackupResult,
  DbExecuteResult,
  ImportBatchInput,
  ImportBatchResult,
  RestoreResult,
} from './types';

export interface DbClient {
  select<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<DbExecuteResult>;
  importBatchTx(input: ImportBatchInput): Promise<ImportBatchResult>;
  backupZip(destZipPath: string): Promise<BackupResult>;
  restoreZip(srcZipPath: string): Promise<RestoreResult>;
  saveSkuImage(skuId: number, bytes: number[] | Uint8Array): Promise<string>;
  deleteSkuImage(relPath: string): Promise<void>;
  getAppDataDir(): Promise<string>;
}

/**
 * Creates a `DbClient` backed by Tauri v2 `invoke` commands in `src-tauri/src/db.rs`.
 */
export function createTauriDbClient(): DbClient {
  return {
    select<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      return invoke<T[]>('db_select', { sql, params });
    },
    execute(sql: string, params: unknown[] = []): Promise<DbExecuteResult> {
      return invoke<DbExecuteResult>('db_execute', { sql, params });
    },
    importBatchTx(input: ImportBatchInput): Promise<ImportBatchResult> {
      return invoke<ImportBatchResult>('db_import_batch_tx', { input });
    },
    backupZip(destZipPath: string): Promise<BackupResult> {
      return invoke<BackupResult>('db_backup_zip', { destZipPath });
    },
    restoreZip(srcZipPath: string): Promise<RestoreResult> {
      return invoke<RestoreResult>('db_restore_zip', { srcZipPath });
    },
    saveSkuImage(skuId: number, bytes: number[] | Uint8Array): Promise<string> {
      return invoke<string>('save_sku_image', { skuId, bytes: Array.from(bytes) });
    },
    deleteSkuImage(relPath: string): Promise<void> {
      return invoke<void>('delete_sku_image', { relPath });
    },
    getAppDataDir(): Promise<string> {
      return invoke<string>('get_app_data_dir', {});
    },
  };
}

export const dbClient: DbClient = createTauriDbClient();
