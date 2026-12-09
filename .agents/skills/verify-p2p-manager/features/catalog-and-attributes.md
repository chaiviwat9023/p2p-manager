# Catalog & Attributes

Manages the two-level apparel catalog: Level 1 `Product` (`product_code`, `pattern`, `unit_cost`, `sale_price`) and Level 2 `Stock SKU` (`color`, standardized `sku_code`, `low_stock_threshold`, WebP thumbnail), plus standard `patterns` and `colors` reference tables.

## Sub-features

- Create / edit / deactivate a `Product` (`เพิ่มสินค้าใหม่`).
- Add / edit a `Stock SKU` color variant under a product, with auto-generated or custom SKU code.
- Upload / delete a SKU thumbnail (resized to WebP via `save_sku_image` / `delete_sku_image`, stored in `$APPDATA/images/`).
- Manage standard `Patterns` (`ลายผ้ามาตรฐาน`) and `Colors` (`สีมาตรฐาน`) in the `ลายผ้าและสีมาตรฐาน` sub-tab.

## How to get to it (user POV)

1. Click sidebar item `รายการสินค้า` (`Catalog & Attributes`).
2. Page header reads `รายการสินค้า`.
3. Sub-tabs switch between the catalog list and `ลายผ้าและสีมาตรฐาน`.

## Driving it with Tauri + SQLite

1. **Create Product:** Click `เพิ่มสินค้าใหม่`, enter a synthetic product code (e.g., `TEST-9001`), choose pattern `ช้าง`, set `unit_cost` (e.g., `85`) and `sale_price` (e.g., `159`), and save.
2. **Add Color Variant (Stock SKU):** Open the product's add-color modal, choose color `ดำ`, confirm the generated SKU code (`TEST-9001-ช้าง-ดำ`), and save.
3. **Attributes Sub-tab:** Switch to `ลายผ้าและสีมาตรฐาน`, add a synthetic pattern/color, confirm it appears, then delete it (allowed only when unused).
4. **Verify SQLite side effects:**
   ```bash
   DB="$HOME/Library/Application Support/com.chaiviwat.p2p-manager/p2p-manager.db"
   sqlite3 "file:${DB}?mode=ro" \
     "SELECT p.id, p.product_code, p.pattern, p.unit_cost, s.sku_code, s.sku_code_norm, s.image_rel_path
      FROM products p LEFT JOIN stock_skus s ON s.product_id = p.id
      WHERE p.product_code = 'TEST-9001';"
   ```
   Expected: row exists with matching `unit_cost`, `sku_code`, and normalized `sku_code_norm`.
5. **Automated coverage:** `src/db/__tests__/repos.test.ts` and `src/services/__tests__/services.test.ts`.

## Gotchas

- `products(product_code, pattern)` and `stock_skus(sku_code_norm)` are unique; duplicate inserts must surface a clear validation/constraint error rather than silently failing.
- Deleting a pattern or color referenced by any `products` / `stock_skus` row is blocked by `PRAGMA foreign_keys = ON`.
- SKU images use Tauri's `asset://` protocol scoped to `$APPDATA/images/**` (`tauri.conf.json`). Broken thumbnails in standalone Chrome are expected; verify image rendering in the native Tauri window.
