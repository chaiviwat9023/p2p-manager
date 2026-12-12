# P2P Manager

Cloud-hosted Progressive Web App (PWA) for apparel production costing, multi-channel sales tracking (**Shopee**, **TikTok**, and **Facebook**), and an append-only inventory ledger built on **Cloudflare Workers (Hono + Static Assets)**, **Cloudflare D1 (SQLite)**, **Cloudflare R2**, and **Cloudflare Access**.

## Documentation

- [GLOSSARY.md](GLOSSARY.md) — Canonical domain vocabulary (`Product Code`, `Pattern`, `Product`, `Color`, `Stock SKU`, `Sale Line`, `Net Units Sold`, `COGS`, `Estimated Revenue`, `Import Batch`, `Needs Attention`, `Stock Movement`, `Opening Balance`, `Current Stock`)
- [AGENTS.md](AGENTS.md) — Architecture boundaries, privacy invariants, and contributor rules

## Key Capabilities

- **Multi-User Cloud PWA:** Shared access for owner and staff from Windows desktops (installable PWA) and mobile phones behind Cloudflare Access, with actor attribution (`created_by`, `updated_by`, `voided_by`, `resolved_by`), optimistic locking (`version` with `409 Conflict` feedback), and automatic focus/30s live refresh.
- **Two-Level Catalog & Private R2 Photos:** `Product` `(Product Code, Pattern)` holds `Unit Cost` and `Catalog Sale Price`; `Stock SKU` `(Product Code, Pattern, Color)` tracks `Current Stock`, low-stock thresholds, Quick Multi-Color batch creation, and resized WebP/JPEG photos stored in private R2.
- **Zero-PII Marketplace `.xlsx` Importer:** Parses Shopee (`orders` sheet) and TikTok (`OrderSKUList` sheet) **client-side in the browser**, stripping buyer names, phone numbers, and addresses before posting whitelisted `RawSaleLine[]` JSON (up to 2,500 lines/upload) to an atomic D1 batch upsert.
- **Needs Attention Queue & SKU Aliases:** Surfaces unresolved `Sale Line`s without silent drops, supports quick-adding a Product + SKU + alias in one atomic batch, and re-resolves unmatched lines automatically.
- **Append-Only Stock Ledger:** Records `Stock Movement`s (`ยกมา`, `รับเข้า`, `ขาย`, `ปรับลด`) with soft-voiding, database-enforced unique same-day `Opening Balance` (`ยกมา`), and derived views (`v_stock_ledger`, `v_current_stock`).
- **Cost & Sales Dashboard:** Reports `Net Units Sold` (`ยกเลิกแล้ว` = `0`, active = `max(quantity - returned_qty, 0)`), `COGS`, and `Estimated Revenue` by `Product` and `Channel`.

## Local Development

Prerequisites: **Node.js 24.x LTS**.

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure local auth bypass (gitignored):**
   ```bash
   cp .dev.vars.example .dev.vars
   ```
   `.dev.vars` sets `ENVIRONMENT=local` and `DEV_AUTH_BYPASS_EMAIL=owner@example.com`. The bypass is only honored on loopback hosts (`localhost` / `127.0.0.1`).

3. **Apply local D1 migrations and seed local dev users:**
   ```bash
   npm run db:migrate:local
   npx wrangler d1 execute p2p-manager-db --local --file=scripts/seed-dev-user.sql
   ```

4. **Start the local Worker + Vite dev server:**
   ```bash
   npm run dev
   ```
   Open the local URL printed by Vite (default `http://localhost:5173`). `@cloudflare/vite-plugin` runs the Hono Worker with local Miniflare D1 and R2 bindings alongside the React frontend.

## Testing & Verification

```bash
# Type-check frontend (tsconfig.json) and Worker (tsconfig.worker.json)
npm run typecheck

# Run pure domain, adapter, service, and React UI smoke tests (jsdom)
npx vitest run

# Run Worker + Miniflare D1/R2 integration tests
npm run test:worker

# Build production SPA + Worker bundle
npm run build
```

## Production Deployment (Cloudflare)

1. **Authenticate Wrangler and create Cloudflare resources:**
   ```bash
   npx wrangler login
   npx wrangler d1 create p2p-manager-db
   npx wrangler r2 bucket create p2p-manager-images
   ```

2. **Configure `wrangler.jsonc`:**
   - Replace `database_id` under `d1_databases` with the UUID returned by `wrangler d1 create`.
   - Set `routes[0].pattern` to your custom domain (e.g. `p2p.yourdomain.com`). Keep `workers_dev: false` so the Worker is only reachable through your Access-protected custom domain.
   - Set `vars.CF_ACCESS_TEAM_DOMAIN` (`https://<your-team>.cloudflareaccess.com`) and `vars.CF_ACCESS_AUD` (Application Audience tag from Cloudflare Zero Trust).
   - Keep `vars.ENVIRONMENT` as `"production"`.

3. **Configure Cloudflare Access (Zero Trust):**
   - In Cloudflare Zero Trust → **Access → Applications**, add a Self-Hosted application matching your custom domain (`p2p.yourdomain.com`).
   - Add an Allow policy for the owner and staff emails (Email OTP or Google identity provider).
   - Copy the Application Audience (`AUD`) tag into `wrangler.jsonc`.

4. **Apply remote D1 migrations and seed initial production users:**
   ```bash
   npm run db:migrate:remote
   npx wrangler d1 execute p2p-manager-db --remote --command \
     "INSERT INTO users (email, display_name, role, status) VALUES ('owner@yourdomain.com', 'Owner', 'owner', 'active');"
   ```
   To deactivate a departing staff member immediately (takes effect on the next API/image request even before their Access JWT expires):
   ```bash
   npx wrangler d1 execute p2p-manager-db --remote --command \
     "UPDATE users SET status = 'inactive', updated_at = datetime('now') WHERE email = 'staff@yourdomain.com';"
   ```
   Also remove the user from your Cloudflare Access policy.

5. **Deploy (and rollback if needed):**
   ```bash
   npm run build
   npm run deploy
   ```
   To revert a Worker/assets release, run `npx wrangler rollback`. Keep future D1 migrations additive and backward-compatible across Worker rollbacks.

## Backup & Data Portability

- **1-Click JSON Export (in-app):** Open **Settings** and click **Export Data (JSON)** (calls `GET /api/export/json`) to download a structured snapshot (`schema_version`, `exported_at`, and all D1 tables including `users`).
- **Point-in-Time Recovery:** Cloudflare D1 Time Travel retains up to 30 days of automatic snapshots for accidental deletions or bad migrations.
- **Full Offline Database Export (CLI):**
  ```bash
  npx wrangler d1 export p2p-manager-db --remote --output=backup-$(date +%Y%m%d).sql
  ```
- **Offline Product Photo Archive (R2 via `rclone`):**
  ```bash
  rclone sync r2:p2p-manager-images ./backups/p2p-manager-images
  ```
