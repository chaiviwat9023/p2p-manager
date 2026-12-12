import {
  exportJsonSnapshot,
  type JsonExportSnapshot,
} from '../api/client';

export interface PickedXlsxFile {
  filename: string;
  buffer: Uint8Array;
}

export interface ExportJsonBackupResult {
  filename: string;
  snapshot: JsonExportSnapshot;
}

function buildDefaultJsonExportFilename(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `p2p-manager-backup-${yyyy}-${mm}-${dd}.json`;
}

/**
 * Fetches a structured JSON snapshot of all D1 tables from `GET /api/export/json`
 * and triggers a one-click browser file download.
 */
export async function exportJsonBackup(): Promise<ExportJsonBackupResult> {
  const snapshot = await exportJsonSnapshot();
  const filename = buildDefaultJsonExportFilename();

  if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
      type: 'application/json',
    });
    const objectUrl = URL.createObjectURL(blob);
    try {
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  return { filename, snapshot };
}

/**
 * Reads a browser-selected `.xlsx` `File` (from `<input type="file">` or drag-and-drop)
 * into a `Uint8Array` for client-side zero-PII workbook parsing.
 */
export async function readXlsxFile(file: File): Promise<PickedXlsxFile> {
  const arrayBuffer = await file.arrayBuffer();
  return {
    filename: file.name || 'import.xlsx',
    buffer: new Uint8Array(arrayBuffer),
  };
}
