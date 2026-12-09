# P2P Manager — Agent & Contributor Instructions

Write all code, comments, documentation, and commit messages in **English** (preserve Thai domain literals such as `ยกมา`, `รับเข้า`, `ขาย`, `ปรับลด`, `ช้าง`, `ริ้ว`, `ดอก`, `พื้น`, `ยกเลิกแล้ว` only where domain data or Thai UI copy requires them).

## Authoritative Sources of Truth (Read First)

1. **`GLOSSARY.md`** — Read before naming domain types, DB columns, UI labels, or tests; use its canonical terms consistently across the repo.
2. **The codebase itself** — `src-tauri/migrations/001_init.sql`, `src-tauri/src/db.rs`, `src/core/`, `src/db/`, `src/services/`, and `src/ui/` are the single technical specification; update code directly instead of adding separate spec docs.

## Architectural Rules & Module Boundaries

- **`src/core/` (100% pure TypeScript):**
  - Keep zero imports from React, DOM, Tauri APIs, or SQLite; use pure JS/TS libraries only (use `exceljs@4.4.0` for `.xlsx` parsing, never legacy `xlsx@0.18.5`).
  - Cover all parsing, normalization, SKU matching, and cost/stock/period calculation logic with `vitest` unit tests.
- **`src/db/` & `src-tauri/` (Rust-managed SQLite via `sqlx`):**
  - Use a single Rust-managed `sqlx::SqlitePool` inside `src-tauri/` (no `tauri-plugin-sql`), enforcing `PRAGMA foreign_keys = ON` and `PRAGMA journal_mode = WAL`, so atomic bulk imports, `VACUUM INTO` backups, and Windows-safe pool shutdown during `.zip` restore work reliably.
  - Keep inventory as an append-only Movement Ledger (`stock_movements`) with derived views (`v_stock_ledger`, `v_current_stock`) rather than mutable stock counters.
  - Maintain `001_init.sql` as the clean `PRAGMA user_version = 1` baseline; introduce schema-versioned migrations or legacy DB rotation only when an existing production database actually needs upgrading.
- **`src/services/`:** Coordinate workflows crossing `src/core/`, `src/db/`, and Tauri filesystem/dialog APIs (import orchestration, WebP image resizing, `.zip` backup/restore).
- **`src/ui/` (React + TypeScript + Tailwind CSS v4):**
  - Wrap all custom component classes in `src/index.css` (e.g., `.wb-input`, `.wb-btn-*`, `.wb-th`, `.wb-td`) inside `@layer components` so Tailwind v4 utilities (such as `pl-9` on icon-prefixed inputs) override cleanly without layout overlap.

## Verification

- Before claiming any feature, bug fix, migration, or UI change works, follow [`.agents/skills/verify-p2p-manager/SKILL.md`](.agents/skills/verify-p2p-manager/SKILL.md).
- Never rely on standalone browser previews (`http://localhost:1420`) to verify DB/IPC behavior — they lack Tauri's `invoke` bridge and can mask real SQLite failures. Treat any visible error banner during verification as a blocker.

## Privacy & Data Handling Invariant

- **Zero buyer PII (enforced in code, not UI banners):** Marketplace adapters (`src/core/adapters/`) must read only whitelisted order/product columns and discard all other columns immediately. Never store in SQLite or render in the UI any buyer names, phone numbers, or shipping addresses.
- **Synthetic fixtures only:** Keep real `.xlsx` exports (e.g., `~/Downloads/p2p-sample/`) and personal data out of git; commit synthetic test fixtures only.
