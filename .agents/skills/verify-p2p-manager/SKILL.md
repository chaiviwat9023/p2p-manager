---
name: verify-p2p-manager
description: >-
  End-to-end verification runbook for P2P Manager (Tauri v2 + Rust sqlx SQLite + React 19 desktop app).
  Use before claiming a feature, bug fix, migration, or UI change works; when running full verification
  gates; or when diagnosing Tauri IPC, SQLite schema, or live desktop behavior.
---

# Verify P2P Manager

P2P Manager is a local-first **Tauri v2 desktop app** (`src-tauri/` Rust `sqlx` SQLite backend + `src/` React 19 / Vite / Tailwind v4 frontend). All database, image, and `.zip` backup operations cross the Tauri IPC bridge (`window.__TAURI_INTERNALS__.invoke`).

**Core verification rule:** Prove behavior against the real Tauri + Rust `sqlx` SQLite stack, not standalone Chrome at `http://localhost:1420`. In a standalone browser, `window.__TAURI_INTERNALS__.invoke` is `undefined` and `App.tsx` swallows bridge failures — masking real SQL, schema, migration, and IPC bugs. Use standalone `localhost:1420` only for static CSS/layout inspection, and label it layout-only.

## Environment & Toolchain

- **Rust toolchain (required in every subshell):**
  ```bash
  export PATH="$HOME/.cargo/bin:$PATH"
  ```
- **Dev server port:** `1420` (`vite.config.ts` sets `strictPort: true`; HMR uses `1421`).
- **Live macOS app data dir:** `~/Library/Application Support/com.chaiviwat.p2p-manager/`
  - Database: `p2p-manager.db` (WAL mode: `-wal`, `-shm`, `PRAGMA foreign_keys = ON`, `PRAGMA user_version = 1`)
  - Images: `images/` (served via Tauri `asset://` protocol)
- **Privacy invariant:** Never use real exports from `~/Downloads/p2p-sample/` or store buyer PII in fixtures, logs, or git.

## 1. Doctor (Run First)

Run the read-only health check before launching or debugging:

```bash
bash .agents/skills/verify-p2p-manager/scripts/doctor.sh
```

It checks `cargo`, `node`, `npm`, `sqlite3`, port `1420` occupancy, running `p2p-manager` processes, and (if present) read-only `PRAGMA user_version` + `PRAGMA integrity_check` on the macOS SQLite DB. If port `1420` or `p2p-manager` is already running, do not launch a second instance against the same DB.

## 2. Automated Verification Gates

Run all four gates from the repo root. Every gate must exit `0` before live desktop verification:

```bash
export PATH="$HOME/.cargo/bin:$PATH"
npm run typecheck
npm test
cargo test --manifest-path src-tauri/Cargo.toml
npm run build
```

What each gate proves:
- `npm run typecheck` — strict TypeScript check across `src/core/`, `src/db/`, `src/services/`, `src/ui/`.
- `npm test` (`vitest run`) — pure domain logic (`src/core/`), Shopee/TikTok `.xlsx` adapters, `node:sqlite` repo & service tests against `src-tauri/migrations/001_init.sql`, and React UI smoke test across all 6 Thai nav tabs (`src/ui/__tests__/appSmoke.test.tsx`).
- `cargo test --manifest-path src-tauri/Cargo.toml` — real Rust `sqlx::SqlitePool` migrations, pragmas (`foreign_keys`, `WAL`), views (`v_stock_ledger`, `v_current_stock`), atomic `db_import_batch_tx` rollback/override preservation, `.zip` backup/restore + WAL cleanup, and path-traversal guards.
- `npm run build` — production Vite bundle into `dist/` (required before `tauri build`).

For Rust-only compile verification without running the GUI:
```bash
export PATH="$HOME/.cargo/bin:$PATH"
cargo check --manifest-path src-tauri/Cargo.toml
```

## 3. Live Desktop Launch & Isolation

**Isolation warning:** `src-tauri/src/lib.rs` resolves `app.path().app_data_dir()` directly with no env override. Launching `npm run tauri dev` opens the user's live macOS database (`~/Library/Application Support/com.chaiviwat.p2p-manager/p2p-manager.db`).

Before any mutating live-app test:
1. Confirm `doctor.sh` reports no running `p2p-manager` instance and port `1420` is free.
2. Snapshot the live app data directory to a scratch folder outside the repo:
   ```bash
   EVIDENCE_DIR="/tmp/p2p-verify-$(date +%Y%m%d-%H%M%S)"
   mkdir -p "$EVIDENCE_DIR"
   APP_DATA="$HOME/Library/Application Support/com.chaiviwat.p2p-manager"
   if [ -d "$APP_DATA" ]; then
     cp -R "$APP_DATA" "$EVIDENCE_DIR/app_data_backup"
   fi
   ```
3. Launch the real desktop app and record its PID:
   ```bash
   export PATH="$HOME/.cargo/bin:$PATH"
   npm run tauri dev > "$EVIDENCE_DIR/tauri-dev.log" 2>&1 &
   TAURI_PID=$!
   ```
4. **Readiness check:** Wait until all three are true:
   - `tauri-dev.log` shows Vite listening on `http://localhost:1420/` and Cargo `Running target/debug/p2p-manager`.
   - `p2p-manager.db` exists and `sqlite3 -readonly "$APP_DATA/p2p-manager.db" "PRAGMA user_version;"` returns `1`.
   - The native `P2P Manager` window renders all 6 sidebar items (default page: `ภาพรวมยอดขายและต้นทุน`).

## 4. Drive Features (Feature Map)

Exercise the real user path in the native window and verify SQLite side effects after each action. Consult the feature map for exact Thai labels, flows, and SQL verification queries:

- Feature index: [features/README.md](./features/README.md)
- Products, Stock SKUs, Patterns & Colors: [features/catalog-and-attributes.md](./features/catalog-and-attributes.md)
- Opening Balance (`ยกมา`), Movements & Voiding: [features/stock-ledger.md](./features/stock-ledger.md)
- Shopee / TikTok `.xlsx` Sales Import: [features/sales-import.md](./features/sales-import.md)
- Needs Attention Queue & SKU Aliases: [features/needs-attention-and-aliases.md](./features/needs-attention-and-aliases.md)
- Dashboard Analytics, Batch Rollback & `.zip` Backup/Restore: [features/dashboard-and-backup.md](./features/dashboard-and-backup.md)

## 5. Evidence Standards

Store proof artifacts in `$EVIDENCE_DIR` (outside the git repo so cleanup never touches them and `git status` stays clean):
- **Automated gates:** save pass/fail summaries and test counts (`vitest`, `cargo test`, `tsc`, `vite build`).
- **Real side effects:** run read-only `sqlite3` queries against `$APP_DATA/p2p-manager.db` (e.g., `v_current_stock`, `stock_movements`, `sale_lines`, `import_batches`, `sku_aliases`) to confirm DB state matches what the UI displays.
- **UI/visual changes:** capture screenshots of the live native Tauri window (`screencapture` or user-confirmed inspection) showing both the action and resulting state.
- **Unverified gaps:** if a change could not be driven in a live GUI window (e.g., headless shell session), explicitly report which checks ran via `cargo test` / `vitest` and which live GUI checks remain unverified.

## 6. Cleanup

Run after every verification run — including failed ones:

1. Stop only the process tree you started (never `killall` unrelated processes):
   ```bash
   kill "$TAURI_PID" 2>/dev/null || true
   ```
   Verify port `1420` is released (`lsof -i :1420`).
2. If you mutated the live macOS DB during verification, restore the backup snapshot only after the `p2p-manager` process has fully exited:
   ```bash
   if [ -d "$EVIDENCE_DIR/app_data_backup" ]; then
     rm -rf "$APP_DATA"
     cp -R "$EVIDENCE_DIR/app_data_backup" "$APP_DATA"
   fi
   ```
3. Confirm `git status` is clean of verification scratch files and that proof artifacts remain intact in `$EVIDENCE_DIR`.
