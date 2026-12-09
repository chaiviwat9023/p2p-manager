# Dashboard Analytics & Backup / Restore

Covers daily/weekly/monthly COGS & Estimated Revenue analytics, Import Batch History rollback (`DashboardPage`), and full `.zip` SQLite + `images/` backup/restore + Sales Channels management (`SettingsBackupPage`).

## Sub-features

- **Dashboard (`ภาพรวมยอดขายและต้นทุน`):**
  - Period granularity switch: `รายวัน`, `รายสัปดาห์`, `รายเดือน`.
  - Channel filter and KPI cards (`Net Units Sold`, `COGS`, `Estimated Revenue`).
  - `ประวัตินำเข้าข้อมูล (Import Batch History)`: inspect past batches and delete/rollback a batch (cascading its `sale_lines`).
- **Settings & Backup (`ตั้งค่าและสำรองข้อมูล`):**
  - `สำรองข้อมูล (.zip)` (`db_backup_zip` using SQLite `VACUUM INTO` + `images/` + `manifest.json`).
  - `กู้คืนข้อมูลจาก (.zip)` (`db_restore_zip` closing the `sqlx::SqlitePool`, swapping DB + clearing `-wal`/`-shm`, reopening pool, and incrementing `restoreVersion` in `App.tsx`).
  - `ช่องทางขาย (Sales Channels)`: add/delete custom channels (`channels` table).

## How to get to it (user POV)

1. **Dashboard:** Default landing page, or click sidebar `ภาพรวมยอดขายและต้นทุน` (`COGS & Analytics`).
2. **Settings & Backup:** Click sidebar `ตั้งค่าและสำรองข้อมูล` (`Backup (.zip) & Channels`).

## Driving it with Tauri + SQLite

1. **Dashboard:** Switch between `รายวัน`, `รายสัปดาห์`, and `รายเดือน`; confirm charts and KPIs re-query without console or IPC errors.
2. **Backup & Restore Roundtrip:**
   - On `ตั้งค่าและสำรองข้อมูล`, click `สำรองข้อมูล (.zip)` and save to `/tmp/p2p-verify-backup.zip`.
   - Inspect archive contents:
     ```bash
     unzip -l /tmp/p2p-verify-backup.zip
     ```
     Expected: contains `manifest.json`, `p2p-manager.db`, and any `images/*` files.
   - Add a temporary test channel (e.g., `TestChannel`), confirm it appears in `channels`, then restore `/tmp/p2p-verify-backup.zip` via `กู้คืนข้อมูลจาก (.zip)`.
   - Confirm `TestChannel` is gone after restore and all pages reload cleanly (`restoreVersion` bump).
3. **Verify SQLite side effects:**
   ```bash
   DB="$HOME/Library/Application Support/com.chaiviwat.p2p-manager/p2p-manager.db"
   sqlite3 "file:${DB}?mode=ro" "SELECT name FROM channels ORDER BY name;"
   sqlite3 "file:${DB}?mode=ro" "PRAGMA quick_check;"
   ```
4. **Automated coverage:**
   - `cargo test --manifest-path src-tauri/Cargo.toml test_backup_and_restore_zip_roundtrip_and_wal_cleanup`
   - `cargo test --manifest-path src-tauri/Cargo.toml test_restore_rejects_path_traversal_and_preserves_live_db`
   - `cargo test --manifest-path src-tauri/Cargo.toml test_restore_rejects_corrupt_db_and_bad_manifest`
   - `cargo test --manifest-path src-tauri/Cargo.toml test_api_sync_nullable_filename_and_batch_cascade`

## Gotchas

- `db_restore_zip` closes the live `SqlitePool` and deletes stale `-wal` / `-shm` files before swapping in the restored DB; never inspect the DB with a write lock while restore is running.
- Deleting a channel referenced by `import_batches`, `sale_lines`, or `sku_aliases` is blocked by foreign key constraints.
