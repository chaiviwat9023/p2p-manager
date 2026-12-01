# Architecture Spec — P2P Manager

**Stack:** Tauri v2 + React + TypeScript + SQLite  
**Development Host:** macOS (unit tests + Tauri dev)  
**Target Distribution:** Windows Installer (`.exe` NSIS via GitHub Actions `windows-latest`)  

### Recommended Version Baseline

| Layer | Package / Tool | Pinned Baseline | Notes |
|---|---|---|---|
| **Runtime** | Node.js | `24.x LTS` (or `26.14.x LTS`) | Host `24.20.0` is ready |
| **Toolchain** | Rust (`rustup`) | `1.100.x` (Stable, Edition 2024) | Required on macOS for `tauri dev` |
| **Desktop Shell** | `tauri` / `@tauri-apps/cli` / `@tauri-apps/api` | `2.13.x` | Keep Rust crate & npm bindings aligned |
| **Tauri Plugins** | `plugin-sql` / `plugin-fs` / `plugin-dialog` | `2.6.x` / `2.7.x` / `2.8.x` | `tauri-plugin-sql` with `sqlite` feature |
| **Frontend** | React + React DOM | `19.3.x` | Production-ready with React Compiler |
| **Bundler** | Vite | `8.4.x` | Rolldown + Oxc build pipeline |
| **Styling** | Tailwind CSS + `@tailwindcss/vite` | `4.3.x` | CSS-first (`@import "tailwindcss";`) |
| **Language** | TypeScript | `6.0.x` *(recommended)* / `7.0.x` | `6.0.x` for plugin stability; `7.0.x` native Go optional |
| **Unit Testing** | Vitest | `5.1.x` | Native Vite 8 integration |
| **Excel Parser** | `exceljs` | `4.4.0` | Standard npm, CVE-clean, free styled `.xlsx` export later; avoid legacy `xlsx@0.18.5` |
| **Windows CI** | `tauri-apps/tauri-action` | `@v1` (`windows-latest`) | Bundles Windows NSIS `.exe` installer |

---

## 1. Key Architectural Decision: Append-Only Movement Ledger in SQLite

### Question
Now that P2P Manager is moving from Excel spreadsheets to a local SQLite desktop app, should inventory still use an **append-only Movement Ledger** or switch to a mutable `current_stock` counter column?

### Decision
**Keep the append-only Movement Ledger** — and combine it with a **derived SQL `VIEW` (`v_current_stock`)** instead of copying marketplace sales into duplicate ledger rows.

### Rationale
1. **Zero sync bugs on re-imports:** Marketplace orders change state over time (an active order in a mid-month export can later become `ยกเลิกแล้ว` or gain `returned_qty`). If `sale_lines` were copied into `stock_movements` as separate rows, every re-import or Needs-Attention fix would require error-prone diffing/reversing. By reading `sale_lines` directly inside `v_stock_ledger`, updating a `sale_line` updates stock automatically and atomically.
2. **Idempotency & batch rollback:** Deleting an erroneous `Import Batch` automatically removes its stock effect without orphaned adjustment rows.
3. **Full audit trail & mistake recovery:** Manual entries (`ยกมา`, `ผลิต`, `ขาย` Facebook, `คืน`, `ปรับเพิ่ม`, `ปรับลด`) are immutable once saved and reversed only via soft-void (`voided_at`, `void_reason`), preserving why stock changed.
4. **SQLite performance:** Unlike Excel array formulas that slow down over thousands of rows, an indexed SQLite `SUM` over tens of thousands of ledger rows executes in `<1 ms`.
5. **Clean stock-take anchoring:** `ยกมา` (`Opening Balance`) acts as a stock-take checkpoint per `Stock SKU`: `v_current_stock` sums from each SKU's latest non-voided `ยกมา` event forward, so historical cost-only imports or pre-count movements never skew today's count.

---

## 2. Layered System Architecture

```text
┌──────────────────────────────────────────────────────────────────────┐
│ Presentation Layer (src/ui/)                                         │
│ React + TypeScript + Tailwind CSS                                    │
│ Pages: Dashboard | Catalog | Stock & Movements | Import | Attention  │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │
┌──────────────────────────────────▼───────────────────────────────────┐
│ Application Services (src/services/)                                 │
│ Import Orchestrator | Image Resizer (WebP) | Zip Backup & Restore    │
└──────────────┬───────────────────────────────────┬───────────────────┘
               │                                   │
┌──────────────▼───────────────┐     ┌─────────────▼───────────────────┐
│ Pure Domain Core (src/core/) │     │ Data Access Layer (src/db/)       │
│ NO UI, NO Tauri, NO SQLite   │     │ Migrations + Typed Repositories   │
│ - adapters/shopee.ts         │     │ Hybrid SQLite Access:             │
│ - adapters/tiktok.ts         │     │ - Standard queries: plugin-sql    │
│ - normalization.ts           │     │ - Atomic import & backup/restore: │
│ - engine.ts                  │     │   custom Rust commands (sqlx)     │
│ Tested with Vitest on macOS  │     └─────────────┬───────────────────┘
└──────────────────────────────┘                   │
                                     ┌─────────────▼───────────────────┐
                                     │ Thin Rust Shell (src-tauri/)      │
                                     │ plugin-sql | plugin-fs | dialog   │
                                     │ sqlx tx & pool lifecycle commands │
                                     │ asset protocol for images/        │
                                     └─────────────────────────────────┘
```

### Module Boundaries
- **`src/core/` (100% pure TypeScript):** Imports only pure JS/TS libraries (`exceljs` `4.4.0` for `.xlsx` parsing; explicitly avoid legacy `xlsx@0.18.5` from public npm due to unpatched CVEs). Has zero imports from React, DOM, Tauri APIs, or SQLite. Every parsing rule, SKU/Color normalization function, and cost/attention calculation is unit-tested via `vitest` directly on macOS.
- **`src/db/` (Hybrid SQLite Access Pattern):** Manages numbered SQLite migrations (`001_init.sql`, etc.), enforces `PRAGMA foreign_keys = ON` and `PRAGMA journal_mode = WAL`, and exposes typed repository functions. Uses `@tauri-apps/plugin-sql` (or typed Rust commands) for standard reads/single-row writes, and delegates multi-statement atomic transactions or connection-lifecycle operations to dedicated Rust `#[tauri::command]` handlers.
- **`src/services/`:** Coordinates multi-step workflows that cross pure core, DB, and filesystem (importing a workbook, resizing/saving product photos, creating/restoring `.zip` backups).
- **`src-tauri/`:** Minimal Rust host registering Tauri v2 plugins (`tauri-plugin-sql` with `sqlite` feature, `tauri-plugin-fs`, `tauri-plugin-dialog`), exposing `appDataDir/images/` via Tauri's asset protocol, and implementing custom `#[tauri::command]` handlers using `sqlx` for capabilities `tauri-plugin-sql`'s JS bridge does not expose:
  1. **Atomic Bulk Import Transaction:** Wraps batch creation and multi-row `sale_lines` upserts in a single `BEGIN` / `COMMIT` / `ROLLBACK` transaction.
  2. **Online Backup:** Streams a consistent snapshot via `VACUUM INTO` / SQLite Online Backup API before creating the `.zip` archive.
  3. **Safe Restore on Windows:** Drops/closes the active SQLite connection pool to prevent Windows `Access Denied` file locks, deletes stale `.db-wal` and `.db-shm` sidecar files, validates & swaps `.db` + `images/`, and reopens the pool.

---

## 3. SQLite Schema (DDL)

```sql
PRAGMA foreign_keys = ON;

-- 1. Reference tables (seeded on migration 001; extensible in UI)
CREATE TABLE channels (
  name TEXT PRIMARY KEY
);

CREATE TABLE patterns (
  name TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE colors (
  name TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. Two-level Catalog
-- Level 1: Cost & Price key = (product_code, pattern)
CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_code TEXT NOT NULL,
  pattern TEXT NOT NULL REFERENCES patterns(name) ON UPDATE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  unit_cost REAL,                        -- nullable until user sets cost
  sale_price REAL,                       -- optional Catalog Sale Price
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (product_code, pattern)
);

-- Level 2: Inventory & Photo key = (product_code, pattern, color)
CREATE TABLE stock_skus (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  color TEXT NOT NULL REFERENCES colors(name) ON UPDATE CASCADE,
  image_rel_path TEXT,                   -- e.g. 'images/sku_42.webp'
  low_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (product_id, color)
);

-- 3. Teachable Matching Rules (Needs Attention resolution memory)
CREATE TABLE sku_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT REFERENCES channels(name), -- NULL = applies to all channels
  match_type TEXT NOT NULL CHECK (match_type IN ('seller_sku', 'product_name')),
  raw_value_norm TEXT NOT NULL,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX idx_sku_aliases_unique
  ON sku_aliases(COALESCE(channel, '*'), match_type, raw_value_norm);

CREATE TABLE color_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  raw_variation_norm TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL REFERENCES colors(name) ON UPDATE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 4. Marketplace Import Batches & Idempotent Sale Lines
CREATE TABLE import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_type TEXT NOT NULL DEFAULT 'xlsx_upload' CHECK (source_type IN ('xlsx_upload', 'api_sync')),
  channel TEXT NOT NULL REFERENCES channels(name),
  period_label TEXT NOT NULL,            -- e.g. '2026-05'
  filename TEXT,                         -- nullable for api_sync batches
  affects_stock INTEGER NOT NULL DEFAULT 1 CHECK (affects_stock IN (0, 1)),
  row_count INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sale_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_batch_id INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  last_batch_id INTEGER NOT NULL REFERENCES import_batches(id),
  channel TEXT NOT NULL REFERENCES channels(name),
  order_id TEXT NOT NULL,
  line_key TEXT NOT NULL,                -- deterministic per-order disambiguator:
                                         -- normalized(seller_sku|variation_raw)#<occurrence_index>
  external_line_id TEXT,                 -- nullable: reserved for Shopee order_item_id/model_id or TikTok order_line_id in Phase 4 API sync
  order_date TEXT,                       -- ISO-8601 when present in export; fallback to batch date for stock cutoff
  order_status_raw TEXT NOT NULL,
  is_cancelled INTEGER NOT NULL CHECK (is_cancelled IN (0, 1)),
  seller_sku_raw TEXT,
  product_name_raw TEXT NOT NULL,
  variation_raw TEXT,
  parsed_code TEXT,
  parsed_pattern TEXT NOT NULL DEFAULT '(none)',
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  returned_qty INTEGER NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  net_quantity INTEGER NOT NULL CHECK (net_quantity >= 0),
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  stock_sku_id INTEGER REFERENCES stock_skus(id) ON DELETE SET NULL,
  unit_cost_snapshot REAL,               -- populated from Product.unit_cost when matched/resolved so historical COGS stays immutable
  manual_product_override INTEGER NOT NULL DEFAULT 0 CHECK (manual_product_override IN (0, 1)),
  manual_color_override INTEGER NOT NULL DEFAULT 0 CHECK (manual_color_override IN (0, 1)),
  -- Reserved for Phase 2 profit module (leave NULL in MVP)
  net_revenue REAL,
  platform_fees REAL,
  currency TEXT NOT NULL DEFAULT 'THB',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (channel, order_id, line_key)
);

CREATE INDEX idx_sale_lines_product ON sale_lines(product_id);
CREATE INDEX idx_sale_lines_stock_sku ON sale_lines(stock_sku_id);
CREATE INDEX idx_sale_lines_last_batch ON sale_lines(last_batch_id);
CREATE INDEX idx_sale_lines_external
  ON sale_lines(channel, order_id, external_line_id)
  WHERE external_line_id IS NOT NULL;

-- 5. Append-Only Manual Stock Movements
CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stock_sku_id INTEGER NOT NULL REFERENCES stock_skus(id) ON DELETE RESTRICT,
  movement_type TEXT NOT NULL CHECK (
    movement_type IN ('ยกมา', 'ผลิต', 'ขาย', 'คืน', 'ปรับเพิ่ม', 'ปรับลด')
  ),
  quantity INTEGER NOT NULL CHECK (quantity > 0), -- always entered positive
  sign INTEGER NOT NULL CHECK (sign IN (-1, 1)),  -- derived from movement_type
  channel TEXT REFERENCES channels(name),         -- required when movement_type = 'ขาย'
  occurred_at TEXT NOT NULL,                      -- ISO-8601 timestamp
  note TEXT NOT NULL DEFAULT '',
  voided_at TEXT,                                 -- non-NULL = soft-voided mistake
  void_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (movement_type != 'ขาย' OR channel IS NOT NULL)
);

CREATE INDEX idx_stock_movements_sku_time
  ON stock_movements(stock_sku_id, occurred_at)
  WHERE voided_at IS NULL;
```

### 3.1 Derived Ledger & Stock Views

```sql
-- Unified read-only ledger combining manual movements and stock-affecting marketplace sales
CREATE VIEW v_stock_ledger AS
SELECT
  'manual' AS source_type,
  sm.id AS source_id,
  sm.stock_sku_id,
  sm.movement_type,
  sm.channel,
  (sm.quantity * sm.sign) AS signed_qty,
  sm.occurred_at,
  sm.note
FROM stock_movements sm
WHERE sm.voided_at IS NULL

UNION ALL

SELECT
  'marketplace' AS source_type,
  sl.id AS source_id,
  sl.stock_sku_id,
  'ขาย' AS movement_type,
  sl.channel,
  -sl.net_quantity AS signed_qty,
  COALESCE(sl.order_date, ib.imported_at) AS occurred_at,
  sl.order_id AS note
FROM sale_lines sl
JOIN import_batches ib ON ib.id = sl.last_batch_id
WHERE sl.stock_sku_id IS NOT NULL
  AND sl.net_quantity > 0
  AND ib.affects_stock = 1;

-- Current Stock anchored to each Stock SKU's latest Opening Balance ('ยกมา')
CREATE VIEW v_current_stock AS
WITH latest_opening AS (
  SELECT
    stock_sku_id,
    MAX(occurred_at) AS opening_at
  FROM stock_movements
  WHERE voided_at IS NULL
    AND movement_type = 'ยกมา'
  GROUP BY stock_sku_id
)
SELECT
  ss.id AS stock_sku_id,
  ss.product_id,
  p.product_code,
  p.pattern,
  ss.color,
  ss.low_stock_threshold,
  COALESCE(SUM(
    CASE
      WHEN lo.opening_at IS NULL OR vl.occurred_at >= lo.opening_at
        THEN vl.signed_qty
      ELSE 0
    END
  ), 0) AS current_stock,
  lo.opening_at AS last_opening_at
FROM stock_skus ss
JOIN products p ON p.id = ss.product_id
LEFT JOIN latest_opening lo ON lo.stock_sku_id = ss.id
LEFT JOIN v_stock_ledger vl ON vl.stock_sku_id = ss.id
GROUP BY ss.id;
```

### 3.2 Important Behavioral Notes on Views & Upserts
- **Same-day Opening Balance (`ยกมา`):** When entering an Opening Balance (`ยกมา`) after a physical count, set `occurred_at` to the exact count timestamp (e.g., end-of-day `2026-12-01T23:59:59` or start-of-day `2026-12-01T00:00:00` depending on whether that day's sales were already excluded or included in the count). Because `v_current_stock` uses `vl.occurred_at >= lo.opening_at`, if two `ยกมา` records ever exist at the exact same timestamp, `stock_movements` validation must prevent duplicate non-voided `ยกมา` entries at identical timestamps for the same `stock_sku_id`.
- **Upsert vs. Batch Delete:**
  - `created_batch_id` tracks which batch originally inserted a `sale_line` (`ON DELETE CASCADE` cleanly rolls back newly inserted lines if a wrong file is deleted immediately after import).
  - `last_batch_id` tracks the most recent batch that touched the row (so `ib.affects_stock` reflects the latest import context).
  - Re-imports preserve `manual_product_override` and `manual_color_override` so manual Needs-Attention fixes are never overwritten by re-uploading an overlapping export.
- **Unallocated Color Sales Warning:** A companion query checks `sale_lines` where `product_id IS NOT NULL AND stock_sku_id IS NULL AND net_quantity > 0 AND ib.affects_stock = 1`, displaying a warning count per `Product` in the Stock screen until the user maps the raw variation via `Color Alias`.
- **Immutable Historical Cost Snapshots (`unit_cost_snapshot`):** Whenever a `sale_line` matches a `Product` with a known `unit_cost` (during import or via Needs Attention resolution), `sale_lines.unit_cost_snapshot` stores that cost. Later updates to `products.unit_cost` (e.g., rising fabric or sewing costs) only affect new/unresolved lines and will not retroactively alter historical COGS unless the user explicitly triggers a recalculation.

---

## 4. Local Storage, Media & Backup Contract

All user data lives under Tauri's `appDataDir()`:

```text
<appDataDir>/
├── p2p-manager.db               # SQLite database (WAL mode)
└── images/
    ├── sku_1.webp               # Resized client-side (max 1024px longest side, WebP)
    └── sku_2.webp
```

### Backup & Restore (`.zip`)
- **Backup:** Executed via a dedicated Rust `#[tauri::command]` using `sqlx` / SQLite's Online Backup API or `VACUUM INTO '<temp>/p2p-manager.db'` so concurrent WAL-mode writes produce a consistent single-file snapshot, then packaged with `manifest.json` (`schema_version`, `exported_at`) and `images/` into a single `.zip`.
- **Restore:** Executed via a Rust `#[tauri::command]` that:
  1. Validates `manifest.json` compatibility and backup DB integrity (`PRAGMA integrity_check;`).
  2. **Closes/drops the active SQLite connection pool** (preventing Windows `Access Denied` OS file locks).
  3. **Deletes any stale `p2p-manager.db-wal` and `p2p-manager.db-shm` sidecar files** so WAL frames from the previous DB never corrupt the restored file.
  4. Atomically swaps `p2p-manager.db` and `images/` (retaining a temporary rollback copy until verified), then reopens the connection pool and reloads application state.

---

## 5. Cross-Platform Development & Windows Build Workflow

1. **Local Development (macOS):**
   - Pure logic & adapters (`src/core/`): fast unit tests via `vitest` (`pnpm test`), no Windows environment required.
   - Desktop UI + SQLite integration: run locally on macOS via `pnpm tauri dev` (requires Rust toolchain via `rustup`).
2. **Windows Installer Build (CI):**
   - GitHub Actions workflow `.github/workflows/build-windows.yml` running on `windows-latest` compiles Rust + WebView2 bundle and outputs the Windows NSIS `.exe` installer artifact on tag/manual dispatch.
   - Because the app is personal-use and initially unsigned, Windows Defender SmartScreen may prompt "More info → Run anyway" on first install.
3. **Testing on Windows:**
   - Smoke-test the generated `.exe` installer on a Windows machine or VM (check Thai font rendering, WebView2 runtime availability, file picker paths, and `.zip` backup/restore).

---

## 6. Future Extension Seams (Post-MVP)

- **Phase 2 — Profit & Fees:** Populate `sale_lines.net_revenue` and `sale_lines.platform_fees` from Shopee fee columns and TikTok settlement/income exports; no ledger or catalog migration required.
- **Phase 3 — Lazada / Additional Channels:** Add `src/core/adapters/lazada.ts` emitting the same canonical `SaleLine` structure and seed `Lazada` in `channels`.
- **Phase 4 — API Ingestion, Multi-Channel Stock Push & Multi-User Scaling:**
  - **API Sync Architecture:** Connect `Tauri Desktop App ←HTTPS→ Tiny Cloud Sync Proxy / OAuth Relay` (e.g., Cloudflare Workers or Railway) rather than embedding marketplace `app_secret`s in the `.exe` or using `localhost` OAuth callbacks (rejected by TikTok/Shopee). The relay handles OAuth HTTPS redirects and short-lived token refreshes (`4h` Shopee `access_token` / `7d` TikTok token), while desktop sync jobs emit `SaleLine`s into `import_batches` (`source_type = 'api_sync'`) matched via `sale_lines.external_line_id`.
  - **Multi-Channel Stock Push:** Add `channel_listings (stock_sku_id, channel, external_item_id, external_model_id)` anchored to `stock_skus` for pushing inventory updates back to marketplaces.
  - **Excel Export:** Add an `.xlsx` export service using `exceljs` reading `v_current_stock` and COGS summaries.
  - **Multi-User / Multi-PC:** Because database access is isolated behind `src/db/` repositories, migrating from local SQLite to PostgreSQL/Supabase or Turso requires swapping only the repository layer without rewriting `src/core/` or `src/ui/`.

---

## 7. Pre-Implementation Verification Checklist

Before implementing `src/core/adapters/` and starting scaffolding:
1. Obtain one recent real Shopee `.xlsx` export and one real TikTok `.xlsx` export to verify the optional `order_date` header names (`วันที่ทำการสั่งซื้อ` / `Created Time`) and numeric formatting.
2. Confirm whether Shopee/TikTok **daily** order exports (used for daily stock tracking) match the exact sheet/column structure of the **monthly** exports documented in the PRD.
