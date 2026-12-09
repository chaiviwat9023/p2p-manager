# Needs Attention & Saved SKU Aliases

Resolution queue for imported `sale_lines` that either failed SKU matching (`SKU ไม่ตรงมาตรฐาน`) or matched a product without a configured unit cost (`ยังไม่ตั้งต้นทุน`), plus teachable `sku_aliases` rules.

## Sub-features

- `SKU ไม่ตรงมาตรฐาน` queue: map an unmatched `seller_sku_raw` / `product_name_raw` to an existing `Stock SKU` (or create a new Product/SKU inline), optionally saving a reusable `SKU Alias`.
- `ยังไม่ตั้งต้นทุน` queue: set `unit_cost` (and optional `sale_price`) on the linked product and backfill `unit_cost_snapshot`.
- `กฎ SKU Alias ที่จำไว้` sub-tab: search and delete saved alias rules.

## How to get to it (user POV)

1. Click sidebar item `รายการรอตรวจสอบ` (`Needs Attention & Aliases`) — or click the amber bottom bar when `attentionCount > 0`.
2. Page header reads `รายการรอตรวจสอบ (Needs Attention)`.
3. Sub-tabs: queue tabs (`SKU ไม่ตรงมาตรฐาน`, `ยังไม่ตั้งต้นทุน`) and `กฎ SKU Alias ที่จำไว้`.

## Driving it with Tauri + SQLite

1. **Resolve Unmatched SKU + Save Alias:** Pick an unmatched line (from a synthetic import), map it to a known `Stock SKU` with "save alias" enabled, and submit.
2. **Verify Queue & Badge Update:** Confirm the resolved line leaves the queue, the sidebar badge count decrements, and the new rule appears under `กฎ SKU Alias ที่จำไว้`.
3. **Verify SQLite side effects:**
   ```bash
   DB="$HOME/Library/Application Support/com.chaiviwat.p2p-manager/p2p-manager.db"
   sqlite3 "file:${DB}?mode=ro" \
     "SELECT id, channel, match_type, match_value_norm, stock_sku_id FROM sku_aliases ORDER BY id DESC LIMIT 10;"
   sqlite3 "file:${DB}?mode=ro" \
     "SELECT id, order_id, stock_sku_id, unit_cost_snapshot, manual_override FROM sale_lines WHERE manual_override = 1 ORDER BY id DESC LIMIT 10;"
   ```
   Expected: alias persisted in `sku_aliases`; resolved `sale_lines` updated with `manual_override = 1`, `stock_sku_id`, and `unit_cost_snapshot`.
4. **Automated coverage:** `cargo test --manifest-path src-tauri/Cargo.toml test_sku_aliases_null_channel_uniqueness` and `src/services/__tests__/services.test.ts`.

## Gotchas

- `sku_aliases` enforces uniqueness even when `channel IS NULL` (applies to all channels) via a normalized unique index; duplicate global aliases must be rejected or upserted cleanly.
- If the seed DB has zero unmatched lines, import a synthetic `.xlsx` containing an unknown Seller SKU first — do not skip this journey and mark it passed on an empty queue.
