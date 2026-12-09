# P2P Manager Feature Map

User-facing verification journeys for all 6 sidebar pages in `src/App.tsx`. Each file covers sub-features, how to reach the screen, how to drive it in the live Tauri app, SQLite side-effect checks, and known gotchas.

| Feature File | Sidebar Label (`nav[aria-label="Main navigation"]`) | Sublabel | Primary Backend / Tables |
| :--- | :--- | :--- | :--- |
| [catalog-and-attributes.md](./catalog-and-attributes.md) | `รายการสินค้า` | `Catalog & Attributes` | `products`, `stock_skus`, `patterns`, `colors`, `save_sku_image` |
| [stock-ledger.md](./stock-ledger.md) | `สต็อกสินค้า` | `Stock & Ledger` | `stock_movements`, `v_stock_ledger`, `v_current_stock` |
| [sales-import.md](./sales-import.md) | `นำเข้าไฟล์ขาย` | `Shopee / TikTok (.xlsx)` | `db_import_batch_tx`, `import_batches`, `sale_lines` |
| [needs-attention-and-aliases.md](./needs-attention-and-aliases.md) | `รายการรอตรวจสอบ` | `Needs Attention & Aliases` | `sale_lines`, `sku_aliases`, `products`, `stock_skus` |
| [dashboard-and-backup.md](./dashboard-and-backup.md) | `ภาพรวมยอดขายและต้นทุน` & `ตั้งค่าและสำรองข้อมูล` | `COGS & Analytics` / `Backup (.zip) & Channels` | `sale_lines`, `import_batches`, `channels`, `db_backup_zip`, `db_restore_zip` |

## Cross-Cutting Checks

- **Sidebar live attention badge:** `App.tsx` queries `listNeedsAttentionLines()` on tab switch and data mutations. When unmatched/missing-cost lines exist, both the `รายการรอตรวจสอบ` nav button and bottom status bar show the live count (`N รายการ`); when `0`, the bottom bar shows `สถานะการจับคู่: ครบถ้วน`.
- **SQLite read-only inspection template:**
  ```bash
  DB="$HOME/Library/Application Support/com.chaiviwat.p2p-manager/p2p-manager.db"
  sqlite3 "file:${DB}?mode=ro" "<SQL>"
  ```
