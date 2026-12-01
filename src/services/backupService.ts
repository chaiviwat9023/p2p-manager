import { open, save } from '@tauri-apps/plugin-dialog';
import { readFile } from '@tauri-apps/plugin-fs';
import {
  dbClient,
  type BackupResult,
  type DbClient,
  type RestoreResult,
} from '../db';

export interface PickedXlsxFile {
  path: string;
  filename: string;
  buffer: Uint8Array;
}

function buildDefaultBackupFilename(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `p2p-manager-backup-${yyyy}-${mm}-${dd}.zip`;
}

function extractFilename(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? 'import.xlsx';
}

function normalizeSelectedPath(selected: string | string[] | null): string | null {
  if (selected == null) return null;
  const path = Array.isArray(selected) ? selected[0] : selected;
  if (!path || path.trim().length === 0) return null;
  return path;
}

/**
 * Exports a consistent SQLite snapshot + images archive to `destZipPath`.
 */
export async function exportBackupArchive(
  destZipPath: string,
  db: DbClient = dbClient,
): Promise<BackupResult> {
  const trimmed = destZipPath.trim();
  if (trimmed.length === 0) {
    throw new Error('Destination backup zip path is required.');
  }
  return db.backupZip(trimmed);
}

/**
 * Restores the SQLite database and `images/` directory from `srcZipPath`.
 */
export async function restoreBackupArchive(
  srcZipPath: string,
  db: DbClient = dbClient,
): Promise<RestoreResult> {
  const trimmed = srcZipPath.trim();
  if (trimmed.length === 0) {
    throw new Error('Source backup zip path is required.');
  }
  return db.restoreZip(trimmed);
}

/**
 * Prompts the user to pick a `.zip` save location and exports a full backup.
 * Returns `null` if the user cancels the dialog.
 */
export async function pickAndExportBackup(
  db: DbClient = dbClient,
): Promise<BackupResult | null> {
  const destPath = await save({
    title: 'Export P2P Manager Backup',
    defaultPath: buildDefaultBackupFilename(),
    filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
  });

  if (!destPath) return null;
  return exportBackupArchive(destPath, db);
}

/**
 * Prompts the user to pick a `.zip` backup file and restores it.
 * Returns `null` if the user cancels the dialog.
 */
export async function pickAndRestoreBackup(
  db: DbClient = dbClient,
): Promise<RestoreResult | null> {
  const selected = await open({
    title: 'Restore P2P Manager Backup',
    multiple: false,
    directory: false,
    filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
  });

  const srcPath = normalizeSelectedPath(selected);
  if (!srcPath) return null;
  return restoreBackupArchive(srcPath, db);
}

/**
 * Prompts the user to pick a `.xlsx` marketplace export file and reads its bytes.
 * Returns `null` if the user cancels the dialog.
 */
export async function pickXlsxFile(): Promise<PickedXlsxFile | null> {
  const selected = await open({
    title: 'Select Marketplace Order Export (.xlsx)',
    multiple: false,
    directory: false,
    filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
  });

  const filePath = normalizeSelectedPath(selected);
  if (!filePath) return null;

  const buffer = await readFile(filePath);
  return {
    path: filePath,
    filename: extractFilename(filePath),
    buffer,
  };
}
