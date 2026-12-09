# Sales Import (Shopee / TikTok `.xlsx`)

Two-step marketplace order import workflow that parses whitelisted `.xlsx` columns via `exceljs`, normalizes SKUs/aliases, previews matches, and commits atomically through `db_import_batch_tx`.

## Sub-features

- Step 1 (`ขั้นตอนที่ 1`): Select channel (`Shopee` or `TikTok`), choose a synthetic `.xlsx` file, set `period_label`, and toggle `ตัดสต็อกอัตโนมัติจากยอดขายนี้` (`affects_stock`).
- Step 2: Review parsed preview (matched SKUs, unmatched `Needs Attention` count, cancelled/returned net quantities) and commit the batch.
- Re-importing the same file/order updates existing `(channel, order_id, line_key)` rows idempotently while preserving `manual_override = 1` resolutions.

## How to get to it (user POV)

1. Click sidebar item `นำเข้าไฟล์ขาย` (`Shopee / TikTok (.xlsx)`).
2. Page header reads `นำเข้าไฟล์ยอดขาย Shopee / TikTok`.

## Driving it with Tauri + SQLite

1. **Generate synthetic fixture (never use real `~/Downloads/p2p-sample/` exports):** Create a small synthetic `.xlsx` in `/tmp/` using the column structure tested in `src/core/adapters/adapters.test.ts`.
2. **Import & Commit:** Select channel, load the synthetic `.xlsx`, verify preview counts, and confirm import.
3. **Verify Idempotency & Privacy:** Re-import the same synthetic `.xlsx`; confirm `updated_count` increments without duplicating `sale_lines`.
4. **Verify SQLite side effects:**
   ```bash
   DB="$HOME/Library/Application Support/com.chaiviwat.p2p-manager/p2p-manager.db"
   sqlite3 "file:${DB}?mode=ro" \
     "SELECT id, channel, period_label, affects_stock, row_count FROM import_batches ORDER BY id DESC LIMIT 5;"
   sqlite3 "file:${DB}?mode=ro" \
     "SELECT id, order_id, line_key, seller_sku_raw, net_quantity, stock_sku_id, manual_override FROM sale_lines ORDER BY id DESC LIMIT 10;"
   ```
   Expected: batch row and `sale_lines` committed atomically; no buyer PII columns exist anywhere in SQLite.
5. **Automated coverage:** `src/core/adapters/adapters.test.ts`, `src/services/__tests__/services.test.ts`, and `cargo test --manifest-path src-tauri/Cargo.toml test_import_batch_tx_rollback_and_override_preservation`.

## Gotchas

- Native file picker (`@tauri-apps/plugin-dialog` + `@tauri-apps/plugin-fs`) only works inside the Tauri desktop runtime.
- Re-importing an order whose line was manually resolved (`manual_override = 1`) must preserve `product_id`, `stock_sku_id`, and `unit_cost_snapshot`.
- Any single invalid line inside `db_import_batch_tx` rolls back the entire batch (including the `import_batches` header row).
