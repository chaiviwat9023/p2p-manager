# P2P Manager — Agent & Contributor Instructions

All code, comments, documentation, and commit messages in this repository must be written in **English** (preserving Thai domain literals such as `ยกมา`, `ช้าง`, `ริ้ว`, `ดอก`, `พื้น`, `ยกเลิกแล้ว`, `ผลิต`, `ขาย`, `คืน`, `ปรับเพิ่ม`, `ปรับลด` only where domain data requires them).

## Authoritative Specifications (Read First)

1. `GLOSSARY.md` — Canonical domain vocabulary (e.g., `Product Code`, `Pattern`, `Product`, `Color`, `Stock SKU`, `Sale Line`, `Net Units Sold`, `COGS`, `Estimated Revenue`, `Import Batch`, `Needs Attention`, `Stock Movement`, `Opening Balance`, `Current Stock`). Use these exact terms across code, types, UI, and tests. Never edit or delete `GLOSSARY.md`.
2. `docs/PRD.md` — Product scope, marketplace adapter column mappings, SKU/Color normalization rules, counting/deduplication rules, and acceptance criteria. Never edit or delete `docs/PRD.md`.
3. `docs/ARCHITECTURE.md` — Layered architecture, SQLite schema and views (`v_stock_ledger`, `v_current_stock`), storage/backup contract, and version baseline. Never edit or delete `docs/ARCHITECTURE.md`.

## Architectural Rules & Module Boundaries

- **`src/core/` (100% pure TypeScript):**
  - Must have **zero imports** from React, DOM, Tauri APIs, or SQLite.
  - Only pure JS/TS libraries (such as `exceljs@4.4.0` for `.xlsx` parsing; never use legacy `xlsx@0.18.5`).
  - All parsing, normalization, and cost/stock calculation logic must be unit-tested via `vitest` directly on macOS.
- **`src/db/` & `src-tauri/` (Rust-managed SQLite via `sqlx`):**
  - Use a single Rust-managed `sqlx::SqlitePool` inside `src-tauri/` (do **not** add `tauri-plugin-sql`), enforcing `PRAGMA foreign_keys = ON` and `PRAGMA journal_mode = WAL`, so atomic bulk imports, `VACUUM INTO` backups, and Windows-safe pool shutdown during `.zip` restore work reliably.
  - Keep inventory as an append-only Movement Ledger (`stock_movements`) combined with derived views (`v_stock_ledger`, `v_current_stock`) rather than mutable stock counters.
- **`src/services/`:** Coordinates workflows crossing `src/core/`, `src/db/`, and Tauri filesystem/dialog APIs (import orchestration, WebP image resizing, `.zip` backup/restore).
- **`src/ui/`:** React + TypeScript + Tailwind CSS v4 presentation layer.

## Privacy & Data Handling Invariant

- **No buyer PII:** Marketplace adapters must read only the mapped order/product columns defined in `docs/PRD.md` and immediately discard all other columns. Never store in SQLite or display in the UI any buyer names, phone numbers, or shipping addresses.
- **No real sample data in git:** Never copy real `.xlsx` exports from `~/Downloads/p2p-sample/` or personal data into this repository. Use synthetic test fixtures only.
