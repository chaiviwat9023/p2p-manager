# P2P Manager — Agent & Contributor Instructions

Write all code, comments, documentation, and commit messages in **English** (preserve Thai domain literals such as `ยกมา`, `รับเข้า`, `ขาย`, `ปรับลด`, `ช้าง`, `ริ้ว`, `ดอก`, `พื้น`, `ยกเลิกแล้ว` only where domain data or Thai UI copy requires them).

## Authoritative Sources of Truth (Read First)

1. **`GLOSSARY.md`** — Read before naming domain types, DB columns, UI labels, or tests; use its canonical terms consistently across the repo.
2. **The codebase itself** — `migrations/0001_init.sql`, `wrangler.jsonc`, `worker/`, `src/core/`, `src/api/`, `src/services/`, and `src/ui/` are the single technical specification; update code directly instead of adding separate spec docs.

## Architectural Rules & Module Boundaries

- **`src/core/` (100% pure TypeScript):**
  - Keep zero imports from React, DOM, Cloudflare Workers APIs, or SQLite; use pure JS/TS libraries only (use `exceljs@4.4.0` for `.xlsx` parsing, never legacy `xlsx@0.18.5`).
  - **Worker subpath boundary (no `exceljs` in Worker):** Worker modules (`worker/`) may only import `exceljs`-free subpaths (`src/core/engine`, `src/core/normalization`, `src/core/types`) and must **never** import `src/core` or `src/core/adapters`. The browser imports `src/core/adapters/` lazily so `.xlsx` parsing stays client-side and `exceljs` is excluded from the Worker bundle and initial page load.
  - Cover all parsing, normalization, SKU matching, and cost/stock/period calculation logic with `vitest` unit tests.
- **`worker/` & `migrations/0001_init.sql` (Cloudflare Workers + Hono + D1 + R2 + Cloudflare Access):**
  - Single Cloudflare Worker (`worker/index.ts`) serves both the Hono REST API (`/api/*`) and the compiled Vite SPA via Cloudflare Workers Static Assets (`wrangler.jsonc`).
  - All `/api/*` routes run behind Hono `csrf()` middleware and `worker/middleware/auth.ts` (Cloudflare Access `RS256` JWKS verification + active D1 `users` lookup; loopback-only local dev bypass via `.dev.vars` when `ENVIRONMENT=local`). Keep auth isolated in `worker/middleware/auth.ts`.
  - Stamp actor IDs (`created_by`, `updated_by`, `voided_by`, `resolved_by`) strictly on the server from `c.var.currentUser.id`.
  - Enforce integer optimistic locking (`version`) on multi-field edits (`products`, `stock_skus`, `sale_lines`) returning `409 VERSION_CONFLICT` with `{ code, latest, updatedByName }`.
  - Keep inventory as an append-only Movement Ledger (`stock_movements`, unique same-day `ยกมา` via `idx_unique_opening_balance`) with derived views (`v_stock_ledger`, `v_current_stock`) rather than mutable stock counters.
  - Use atomic `env.DB.batch([...])` for multi-statement writes (Quick Multi-Color Add, SKU-code cascade, marketplace import batches via `batch_key`, batch deletion, and quick-add/re-resolve).
  - Store product photos in private Cloudflare R2 (`skus/<skuId>/<uuid>.<ext>`), validated by size (`<= 2 MB`) and magic bytes (`WEBP` / `JPEG`), served via `/api/images/:key+` with `Cache-Control: private, no-cache`, `ETag`, and `X-Content-Type-Options: nosniff`.
  - Keep `migrations/0001_init.sql` as the D1 baseline (do not add `PRAGMA user_version`); future schema changes must be additive, backward-compatible numbered migrations in `migrations/`. Keep dev seed SQL in `scripts/` (never in `migrations/`).
- **`src/api/` & `src/services/`:**
  - `src/api/client.ts` is the typed `fetch` client (`redirect: 'manual'`, `credentials: 'same-origin'`) that parses `409 VERSION_CONFLICT` into `VersionConflictError` and triggers session-expiry handling on `opaqueredirect` or `401`.
  - `src/services/` coordinates client-side workflows across `src/core/`, `src/api/`, and browser APIs (lazy `.xlsx` parsing with 2,500-line cap, Canvas WebP/JPEG resizing for R2 upload, and 1-click JSON export).
- **`src/ui/` (React 19 + TypeScript + Tailwind CSS v4):**
  - Wrap all custom component classes in `src/index.css` (e.g., `.wb-input`, `.wb-btn-*`, `.wb-th`, `.wb-td`) inside `@layer components` so Tailwind v4 utilities (such as `pl-9` on icon-prefixed inputs) override cleanly without layout overlap.
  - Use `useLiveRefresh` for focus/visibility/30s polling and pause it while edit modals are open or the session has expired.

## Verification

- Before claiming any feature, bug fix, migration, or UI change works, follow [`.agents/skills/verify-p2p-manager/SKILL.md`](.agents/skills/verify-p2p-manager/SKILL.md).
- Run all automated gates (`npm run typecheck`, `npx vitest run`, `npm run test:worker`, `npm run build`) and verify live behavior against `npm run dev` (Cloudflare Vite plugin with local Miniflare D1/R2 + `.dev.vars`) at both desktop and mobile viewports. Treat any visible error banner or console/network error during verification as a blocker.

## Cloudflare Deployment

- Use Wrangler (`npx wrangler` / `npm run ...`) for Workers builds, deployments, and D1 migrations (this project uses `wrangler.jsonc` + `@cloudflare/vite-plugin`). Use the `cf` CLI for Cloudflare Account/Zone API tasks outside Wrangler.
- Always run `npm run build` and `npx wrangler deploy --dry-run` before any production deployment.
- Never run `wrangler login` or `cf auth login`. Run all authenticated Cloudflare commands through Automic Vault:
  `av inject +CLOUDFLARE_API_TOKEN -- <command>` (e.g., `av inject +CLOUDFLARE_API_TOKEN -- npm run deploy`).
- Obtain explicit owner approval (L3) before executing remote Cloudflare writes (`d1 create`, `r2 bucket create`, `db:migrate:remote`, or `deploy`).

## Privacy & Data Handling Invariant

- **Zero buyer PII (enforced in code, not UI banners):** Marketplace adapters (`src/core/adapters/`) run strictly in the browser, read only whitelisted order/product columns, and discard all other columns before any HTTP request is sent. Never transmit, store in D1, or render in the UI any buyer names, phone numbers, or shipping addresses.
- **Synthetic fixtures & secrets hygiene:** Keep real `.xlsx` exports (e.g., `~/Downloads/p2p-sample/`), `.dev.vars`, and `.wrangler/` out of git; commit synthetic test fixtures only.
