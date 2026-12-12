---
name: verify-p2p-manager
description: >-
  End-to-end verification runbook for P2P Manager (Cloudflare Workers + Hono + D1 + R2 + React 19 PWA).
  Use before claiming a feature, bug fix, migration, or UI change works; when running full verification
  gates; or when diagnosing Worker API, D1 schema, R2 images, or live browser/PWA behavior.
---

# Verify P2P Manager

P2P Manager is a cloud-hosted **Progressive Web App (PWA)** running on **Cloudflare Workers (Hono API + Static Assets)**, **Cloudflare D1 (SQLite)**, and **Cloudflare R2 (private product photos)** with a **React 19 + Vite + Tailwind CSS v4** frontend.

**Core verification rule:** Prove behavior against the real Cloudflare Worker + Miniflare D1/R2 stack (`npm run test:worker` and `npm run dev` via `@cloudflare/vite-plugin`), not mocked-only unit tests. Treat any visible error banner, console error, or failed `/api/*` network request during verification as a blocker.

## Environment & Local State

- **Runtime:** Node.js 24.x LTS (`npm ci` / `npm install`).
- **Local auth bypass:** `.dev.vars` (copied from `.dev.vars.example`, gitignored) with `ENVIRONMENT=local` and `DEV_AUTH_BYPASS_EMAIL=owner@example.com`. Only honored on loopback (`localhost` / `127.0.0.1`).
- **Local D1 & R2 persistence:** `.wrangler/state/v3/` (gitignored, managed by Wrangler/Miniflare).
- **Local dev server:** `npm run dev` (Vite + `@cloudflare/vite-plugin`, default `http://localhost:5173`).
- **Safety invariant:** Never run `wrangler deploy` or `--remote` D1/R2 commands during local verification unless explicitly requested by the user.
- **Privacy invariant:** Never use real exports from `~/Downloads/p2p-sample/` or store buyer PII in fixtures, logs, or git.

## 1. Automated Verification Gates

Run all four gates from `projects/p2p-manager/`. Every gate must exit `0` before live browser verification:

```bash
npm run typecheck
npx vitest run
npm run test:worker
npm run build
```

What each gate proves:
- `npm run typecheck` — strict TypeScript check across both `tsconfig.json` (frontend + `src/core/`) and `tsconfig.worker.json` (`worker/` + `exceljs`-free `src/core/` subpaths).
- `npx vitest run` — pure domain logic (`src/core/`), Shopee/TikTok `.xlsx` adapters (zero-PII browser parsing), client services (`src/services/` — Safari JPEG fallback, 2,500-line cap, JSON export), and React UI smoke tests (`src/ui/__tests__/appSmoke.test.tsx` — all 6 tabs, `409 Conflict` banner, `opaqueredirect` session expiry, `useLiveRefresh`).
- `npm run test:worker` — Worker + Miniflare D1/R2 integration tests (`vitest.worker.config.ts`, `worker/__tests__/api.test.ts`): auth (`401`/`403`/JWKS/CSRF/inactive user), Quick Multi-Color Add atomicity, `409 VERSION_CONFLICT`, `PATCH /api/products/:id` SKU cascade + cost-snapshot backfill, unique same-day `ยกมา` (`idx_unique_opening_balance`), single-batch atomic import + 2,500-line cap + batch delete, R2 upload/magic-byte/`304`/delete/orphan cleanup, and JSON export.
- `npm run build` — production Vite + `@cloudflare/vite-plugin` bundle into `dist/` (verify `dist/client/manifest.webmanifest`, `dist/client/icons/icon-192.png`, `dist/client/icons/icon-512.png`, and zero `@tauri-apps/*` or Worker-side `exceljs` references).

## 2. Local D1/R2 Setup & Live Dev Launch

Before driving the UI locally:

1. Ensure `.dev.vars` exists:
   ```bash
   test -f .dev.vars || cp .dev.vars.example .dev.vars
   ```
2. Apply migrations and seed local dev users into local D1:
   ```bash
   npm run db:migrate:local
   npx wrangler d1 execute p2p-manager-db --local --file=scripts/seed-dev-user.sql
   ```
3. Launch the local Worker + Vite dev server and wait until it listens:
   ```bash
   EVIDENCE_DIR="/tmp/p2p-verify-$(date +%Y%m%d-%H%M%S)"
   mkdir -p "$EVIDENCE_DIR"
   npm run dev > "$EVIDENCE_DIR/vite-dev.log" 2>&1 &
   DEV_PID=$!
   ```
4. **Readiness check:**
   - `curl -s http://localhost:5173/api/me` returns HTTP `200` with `owner@example.com` (`active`).
   - Opening `http://localhost:5173/` renders all 6 navigation views without console or network errors.

## 3. Drive Features & Inspect Rendered UI

Verify changed views at both **desktop (`1280×800`)** and **mobile (`390×844`)** viewports:
- **Navigation & Auth:** `/api/me` user badge, responsive mobile drawer / quick tabs, and PWA manifest (`/manifest.webmanifest`).
- **Catalog & Attributes:** Two-level Product/SKU CRUD, Quick Multi-Color Add, `409 VERSION_CONFLICT` handling, and R2 photo upload/display (`/api/images/skus/...`).
- **Stock Ledger:** Opening Balance (`ยกมา`, same-day duplicate rejection), Stock In/Out (`รับเข้า`, `ปรับลด`), soft-voiding, actor display names, and mobile SKU cards.
- **Marketplace Import:** Synthetic `.xlsx` browser parse (confirm Network payload contains only whitelisted `RawSaleLine[]` fields and zero buyer PII), `affects_stock` toggle, and batch deletion.
- **Needs Attention & Aliases:** Resolve unmatched lines, Quick-Add Product + SKU + alias, and Re-resolve.
- **Dashboard & Settings:** COGS / Net Units Sold / Estimated Revenue charts, active team list, and **Export Data (JSON)** (`GET /api/export/json`).

You can inspect local D1 state directly after UI actions with:
```bash
npx wrangler d1 execute p2p-manager-db --local --command "SELECT * FROM v_current_stock LIMIT 20;"
```

Feature reference guides in `./features/` document Thai UI labels and domain assertions (note: where those guides mention SQLite queries, run them via `npx wrangler d1 execute p2p-manager-db --local --command "..."`).

## 4. Evidence & Cleanup

1. Store logs, command outputs, and screenshots in `$EVIDENCE_DIR` (outside the git repo).
2. Stop only the dev server process you started:
   ```bash
   kill "$DEV_PID" 2>/dev/null || true
   ```
3. Confirm `git status` is clean of verification scratch files (`.dev.vars` and `.wrangler/` remain gitignored).
4. Report exact commands run, pass/fail counts, and any checks that could not be executed in the current session.
