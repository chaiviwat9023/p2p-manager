# Stock & Ledger

Tracks per-color inventory (`Current Stock`) via an append-only Movement Ledger (`stock_movements`) combined with derived SQLite views (`v_stock_ledger` and `v_current_stock`).

## Sub-features

- View stock grouped by product (`จัดกลุ่มตามสินค้า`) or flat by SKU (`แสดงรายสีทั้งหมด`), with search and inactive toggle.
- Record an Opening Balance anchor (`ตั้งยอดนับจริง (ยกมา)` — movement type `ยกมา`).
- Record append-only movements (`บันทึกความเคลื่อนไหว` — `รับเข้า`, `ขาย`, `ปรับลด`).
- Inspect SKU movement history drawer and Void an erroneous movement (`ยืนยันการยกเลิกรายการสต็อก (Void)`).

## How to get to it (user POV)

1. Click sidebar item `สต็อกสินค้า` (`Stock & Ledger`).
2. Page header reads `สต็อกและความเคลื่อนไหว`.
3. Top action buttons: `ตั้งยอดนับจริง (ยกมา)` and `บันทึกความเคลื่อนไหว`.

## Driving it with Tauri + SQLite

1. **Opening Balance Anchor:** Click `ตั้งยอดนับจริง (ยกมา)`, select a `Stock SKU`, set quantity (e.g., `20`), enter note, and save.
2. **Subsequent Movement:** Click `บันทึกความเคลื่อนไหว`, record `รับเข้า` `+5`, then `ปรับลด` `-2`. Confirm displayed `Current Stock` equals `23`.
3. **Void Movement:** Open the SKU's movement history, void the `ปรับลด` entry with a reason, and confirm `Current Stock` recalculates to `25` while the voided row remains visible in history.
4. **Verify SQLite side effects:**
   ```bash
   DB="$HOME/Library/Application Support/com.chaiviwat.p2p-manager/p2p-manager.db"
   sqlite3 "file:${DB}?mode=ro" \
     "SELECT sku_code, current_stock, low_stock_threshold FROM v_current_stock ORDER BY sku_code LIMIT 20;"
   sqlite3 "file:${DB}?mode=ro" \
     "SELECT id, stock_sku_id, movement_type, quantity, is_voided, void_reason FROM stock_movements ORDER BY id DESC LIMIT 10;"
   ```
   Expected: `v_current_stock` matches UI numbers; voided rows have `is_voided = 1` and are preserved (never hard-deleted).
5. **Automated coverage:** `cargo test --manifest-path src-tauri/Cargo.toml test_stock_ledger_and_current_stock_opening_anchor_and_affects_stock` and `src/db/__tests__/repos.test.ts`.

## Gotchas

- `v_current_stock` anchors at the **latest non-voided `ยกมา`** movement by `effective_at` (tie-broken by `id`). Any movement or sale before that anchor timestamp is intentionally excluded from `Current Stock`.
- Sales only deduct stock when their `import_batches.affects_stock = 1`, `sale_lines.is_cancelled = 0`, and `sale_lines.stock_sku_id IS NOT NULL`.
