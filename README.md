# P2P Manager

Local-first Windows desktop application (developed on macOS) for managing apparel production costing, multi-channel sales tracking (**Shopee**, **TikTok**, and **Facebook**), and an append-only inventory ledger backed by local SQLite and product photos.

## Documentation

- [GLOSSARY.md](GLOSSARY.md) — Canonical domain vocabulary (`Product Code`, `Pattern`, `Product`, `Color`, `Stock SKU`, `Sale Line`, `Net Units Sold`, `COGS`, `Estimated Revenue`, `Import Batch`, `Needs Attention`, `Stock Movement`, `Opening Balance`, `Current Stock`)
- [docs/PRD.md](docs/PRD.md) — Product scope, Shopee/TikTok `.xlsx` column mappings, normalization & counting rules, and acceptance criteria
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Layered Tauri v2 + React + TypeScript + SQLite (`sqlx`) architecture, schema/views (`v_stock_ledger`, `v_current_stock`), and backup/restore contract

## Key Capabilities

- **Two-Level Catalog & Photos:** `Product` `(Product Code, Pattern)` holds `Unit Cost` and `Catalog Sale Price`; `Stock SKU` `(Product Code, Pattern, Color)` tracks `Current Stock`, low-stock thresholds, and resized local WebP photos.
- **Marketplace `.xlsx` Importer:** Parses Shopee (`orders` sheet) and TikTok (`OrderSKUList` sheet, skipping row 2) with idempotent per-line upserts, `affects_stock` toggle per `Import Batch`, and **zero buyer PII** (names, phones, and addresses are ignored and never stored).
- **Needs Attention Queue:** Surfaces unresolved `Sale Line`s without silent drops and saves `SKU Alias` and `Color Alias` rules for future imports.
- **Append-Only Stock Ledger:** Records `Stock Movement`s (`ยกมา`, `ผลิต`, `ขาย`, `คืน`, `ปรับเพิ่ม`, `ปรับลด`) with soft-voiding and computes `Current Stock` from each `Stock SKU`'s latest `Opening Balance` (`ยกมา`).
- **Cost & Sales Dashboard:** Reports `Net Units Sold` (`ยกเลิกแล้ว` = `0`, active = `max(quantity - returned_qty, 0)`), `COGS`, and `Estimated Revenue` (pre-fee reference metric) by `Product` and `Channel`.

## Local Development & Tests (macOS)

Prerequisites: **Node.js 24.x LTS** and **Rust stable** (`rustup`).

```bash
# Install dependencies
npm install

# Type-check frontend & core TypeScript
npm run typecheck

# Run Vitest unit & UI smoke tests (core, adapters, db repos, services, UI)
npx vitest run

# Run Rust SQLite / backup-restore / migration tests
cd src-tauri && cargo test

# Launch the desktop app locally in dev mode
npm run tauri dev
```

## Windows `.exe` Installer (GitHub Actions)

The workflow [`.github/workflows/build-windows.yml`](.github/workflows/build-windows.yml) runs on `windows-latest`, verifies `npm run typecheck`, `npx vitest run`, and `cargo test`, and builds the Windows **NSIS** `.exe` installer via `tauri-apps/tauri-action@v1` (`--bundles nsis`).

- **Manual build (no git tag):** Open **Actions → Build Windows Installer → Run workflow** (`workflow_dispatch`) and download the `p2p-manager-windows-nsis` artifact containing the `.exe` installer.
- **Tagged release:** Push a `v*` tag to build and publish a GitHub Release automatically:
  ```bash
  git tag v0.1.0
  git push origin v0.1.0
  ```

### Windows Defender SmartScreen Notice (หมายเหตุการติดตั้งบน Windows)

Because personal-use builds are not code-signed with a commercial EV certificate, Windows Defender SmartScreen may display *"Windows protected your PC"* on first launch:
- Click **More info** → **Run anyway**
- *(ภาษาไทย)* หาก Windows แจ้งเตือน SmartScreen ให้กด **ข้อมูลเพิ่มเติม (More info)** → **เรียกใช้ต่อไป (Run anyway)**

## Data Storage & `.zip` Backup / Restore

All application data lives locally under Tauri's `appDataDir()`:
- `p2p-manager.db` — SQLite database (WAL mode)
- `images/` — Resized product WebP photos

**Operational Notes (การสำรองและกู้คืนข้อมูล `.zip`):**
- **Backup (สำรองข้อมูล):** Go to **Settings & Backup** inside the app to export a `.zip` archive containing a consistent SQLite snapshot (`VACUUM INTO`), `manifest.json`, and the `images/` folder.
- **Restore (กู้คืนข้อมูล):** Select a previously exported `.zip` file in **Settings & Backup**. The app validates `manifest.json` and database integrity (`PRAGMA integrity_check;`), closes the active SQLite connection pool to prevent Windows file locks, removes stale `-wal`/`-shm` sidecar files, atomically swaps `p2p-manager.db` and `images/`, and reloads state.
- ควรสำรองข้อมูลเป็นไฟล์ `.zip` เก็บไว้ก่อนอัปเดตเวอร์ชันโปรแกรม หรือก่อนนำเข้าไฟล์ย้อนหลังจำนวนมาก
