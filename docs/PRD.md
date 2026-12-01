# PRD — P2P Manager (Desktop MVP)

**Owner:** Chaiviwat  
**Status:** Draft for Review  
**Scope:** Local-first Windows desktop application (developed on macOS) for personal use  

---

## 1. Summary & Background

P2P Manager is a local-first desktop application for an apparel manufacturing business selling identical products across **Shopee**, **TikTok Shop**, and **Facebook** page chat. It replaces both the manual paper cost-calculation workflow and the starter Excel stock workbook (`ระบบจัดการสต๊อก-เริ่มต้น.xlsx`) with a single application backed by a local SQLite database and local product photos.

Key domain realities established from historical data and operations:
- **One Product Code = one size** across all channels (4-digit numeric code such as `3941`, `3839`, `3734`).
- **Two-key structure:** production **Unit Cost** is determined by `(Product Code, Pattern)` (**Product**), whereas physical inventory and product photos are tracked by `(Product Code, Pattern, Color)` (**Stock SKU**).
- **Shopee** and **TikTok** export `.xlsx` order spreadsheets in different formats and languages, and roughly ~10% of real order lines have blank or non-standard `Seller SKU` values.
- **Facebook** sales are closed manually in chat and have no spreadsheet export, so stock deductions for Facebook must be entered directly as **Stock Movements**.
- **Stock is tracked as an append-only Movement Ledger** (not a mutable running balance) so every stock change is auditable and Marketplace imports never desync manual adjustments.

---

## 2. Goals & Non-Goals

### 2.1 MVP Goals (In Scope)

- **G1. Two-Level Product Catalog & Photos:** Maintain `Product` records keyed by `(Product Code, Pattern)` with `Unit Cost` and `Catalog Sale Price`, and `Stock SKU` variants keyed by `(Product Code, Pattern, Color)` with resized local product photos, active/inactive status, and low-stock thresholds.
- **G2. Marketplace `.xlsx` Importer (Shopee & TikTok):** Import Shopee (`orders` sheet, Thai headers in row 1) and TikTok (`OrderSKUList` sheet, English headers in row 1, skipping row 2 field descriptions) with idempotent per-line upsert and `Import Batch` tracking/rollback.
- **G3. Normalization & Teachable Aliases:** Automatically parse `Seller SKU` into `(Product Code, Pattern)` (handling formatting variants and defaulting missing pattern to `(none)`), resolve `Color` from raw variation text via `Color Alias` rules, and allow adding new `Pattern` or `Color` values without code changes.
- **G4. Immediate Cost & Estimated Sales Tracking:** Compute `Net Units Sold` (`ยกเลิกแล้ว` = 0; active = `max(quantity - returned_qty, 0)`), `COGS` (`Net Units Sold × Unit Cost`) at the `Product` level, and `Estimated Revenue` (`Net Units Sold × Catalog Sale Price`) as a secondary metric across channels and periods.
- **G5. In-App Needs Attention Resolution:** Surface all unresolved `Sale Line`s without silent drops and let the user resolve them inside the app:
  1. Missing `Product` or `Unit Cost` → Quick-Add / edit cost and immediately recalculate.
  2. Blank or non-standard `Seller SKU` (~10% of real lines) → Manually assign to a `Product` and optionally save a `SKU Alias` rule.
  3. Unrecognized `Color` → Non-blocking for `COGS`; assign a canonical `Color` and save a `Color Alias` rule for stock attribution.
- **G6. Stock Movements Ledger (Replaces Excel Workbook in MVP):** Record manual `Stock Movement`s (`ยกมา`, `ผลิต`, `ขาย`, `คืน`, `ปรับเพิ่ม`, `ปรับลด`), automatically deduct matched stock-affecting Shopee/TikTok `Sale Line`s from `Current Stock`, provide an `affects_stock` toggle per `Import Batch` (so historical pre-go-live imports do not corrupt current inventory), and show low-stock / negative-stock alerts plus unallocated-color sales warnings.
- **G7. Local Media & Backup/Restore:** Store compressed images locally in an `images/` folder beside SQLite and provide one-click `.zip` Backup & Restore containing both the database and all photos.
- **G8. Privacy Invariant:** Read only required order/product columns from marketplace exports; never store or display buyer names, phone numbers, or addresses.

### 2.2 Explicit Non-Goals (Out of MVP — Do Not Build Now)

- **N1.** Importing catalog/ledger rows from the legacy `ระบบจัดการสต๊อก-เริ่มต้น.xlsx` workbook.
- **N2.** Exporting reports to `.xlsx` files.
- **N3.** Actual marketplace payouts, commissions/platform fees, and net profit calculation (reserve nullable `net_revenue` and `platform_fees` fields in the schema for Phase 2).
- **N4.** Direct Shopee/TikTok API sync or automated stock-push locking back to marketplaces.
- **N5.** Material / Bill of Materials (BOM) costing, Lazada adapter, multi-user login, or cloud sync.

---

## 3. Core Use Cases

| ID | Use Case | User Flow & Outcome |
|---|---|---|
| **UC-1** | **Manage Product Catalog & Color Photos** | Add, search, edit, or deactivate `Product`s `(Product Code, Pattern)` with `Unit Cost` and `Catalog Sale Price`, and manage `Stock SKU` color entries with per-color photos and low-stock thresholds. |
| **UC-2** | **Record Opening Balance & Manual Stock Movements** | Enter `ยกมา` (`Opening Balance`) after a physical count, or log `ผลิต`, `ขาย` (e.g., Facebook chat sales), `คืน`, `ปรับเพิ่ม`, and `ปรับลด` with positive quantities; reverse mistakes via voiding rather than silent edits. |
| **UC-3** | **Import Shopee / TikTok Order Exports** | Select a `.xlsx` file, confirm channel, period label, and whether `affects_stock` is enabled; preview parsed line counts, upsert orders idempotently (updating cancelled/returned statuses without duplication), and inspect/rollback `Import Batch`es. |
| **UC-4** | **Resolve Needs Attention Queue** | Filter unresolved `Sale Line`s by issue type (`no_product_code`, `missing_product_or_cost`, `unmatched_color`), Quick-Add missing products/costs, assign blank SKUs with optional `SKU Alias` persistence, or map raw variation text with `Color Alias` persistence. |
| **UC-5** | **Track Current Stock & Movement History** | View `Current Stock` per `Stock SKU` computed from the latest `ยกมา` anchor plus manual movements and stock-affecting `Sale Line`s; inspect per-SKU ledger history, low-stock badges, and warnings when sold `Product` units still lack a resolved `Color`. |
| **UC-6** | **View Cost & Sales Dashboard** | Inspect `Net Units Sold`, `COGS`, and `Estimated Revenue` broken down by `Product` and `Channel` (Shopee / TikTok / manual `ขาย`), filtered by period/date range. |
| **UC-7** | **Backup & Restore Local Data** | Export a single `.zip` archive containing the SQLite database and `images/` directory, or restore from a previous backup archive. |

---

## 4. Functional Specifications

### 4.1 Catalog & Reference Data

Pre-seeded reference lists (all user-extensible in-app; never hardcoded in logic):
- **Channels:** `Facebook`, `Shopee`, `TikTok`
- **Patterns:** `(none)`, `ช้าง`, `ริ้ว`, `ดอก`, `พื้น`
- **Colors:** `ขาว`, `ดำ`, `น้ำตาล`, `แดง`, `น้ำเงิน`, `ฟ้า`, `เขียว`
- **Movement Types:**
  - `ยกมา` (`+1`) — Opening physical count anchor
  - `ผลิต` (`+1`) — Produced into inventory
  - `ขาย` (`-1`) — Manual sale (requires Channel, e.g., `Facebook`)
  - `คืน` (`+1`) — Manual customer return / cancellation restock
  - `ปรับเพิ่ม` (`+1`) — Positive stock adjustment
  - `ปรับลด` (`-1`) — Negative stock adjustment

### 4.2 Marketplace Import Adapters & Column Mappings

**Privacy Rule:** Adapters must read **only** the mapped columns below and immediately discard/ignore all other columns (including buyer names, phones, and addresses).

**Shopee Adapter:**
- Format: `.xlsx`, sheet name `orders`, headers in **row 1** (Thai), data starts **row 2**.

| Canonical Field | Shopee Column Header | Required |
|---|---|---|
| `order_id` | `หมายเลขคำสั่งซื้อ` | Yes |
| `order_status_raw` | `สถานะการสั่งซื้อ` | Yes |
| `seller_sku` | `เลขอ้างอิง SKU (SKU Reference No.)` | Yes |
| `product_name` | `ชื่อสินค้า` | Yes |
| `variation_raw` | `ชื่อตัวเลือก` | Yes |
| `quantity` | `จำนวน` | Yes |
| `returned_qty` | `จำนวนที่ส่งคืน` | Yes |
| `order_date` | `วันที่ทำการสั่งซื้อ` *(verify against sample)* | Optional |

**TikTok Shop Adapter:**
- Format: `.xlsx`, sheet name `OrderSKUList`, headers in **row 1** (English), **row 2 is a field-description row and must be skipped**, data starts **row 3**.

| Canonical Field | TikTok Column Header | Required |
|---|---|---|
| `order_id` | `Order ID` | Yes |
| `order_status_raw` | `Order Status` | Yes |
| `seller_sku` | `Seller SKU` | Yes |
| `product_name` | `Product Name` | Yes |
| `variation_raw` | `Variation` | Yes |
| `quantity` | `Quantity` | Yes |
| `returned_qty` | `Sku Quantity of return` | Yes |
| `order_date` | `Created Time` *(verify against sample)* | Optional |

### 4.3 SKU & Color Normalization Rules

1. **Product Code extraction:** Match leading digits from trimmed `seller_sku` (`^(\d+)`). Always store as a string (never cast to integer). If no leading digits exist, check saved `SKU Alias` rules; if still unmatched, set `product_code = null` and flag `no_product_code` in **Needs Attention**.
2. **Pattern extraction:** Take the remainder after leading digits, strip `(`, `)`, `-`, and all whitespace. If empty, assign `(none)`. Example: `3941(ช้าง)`, `3941 (ช้าง)`, `3941 ช้าง`, `3941ช้าง` all normalize to `("3941", "ช้าง")`.
3. **Color extraction:** Match `variation_raw` against:
   - Exact or token match in `Color Alias` table (case/whitespace normalized), then
   - Canonical `Color` names present in `variation_raw` (longest/most specific match first, e.g., match `น้ำเงิน` or `ฟ้า` cleanly without substring collisions).
   - If no unique canonical `Color` matches, leave `stock_sku_id = null` and surface `unmatched_color` in **Needs Attention** without blocking `COGS`.

### 4.4 Counting, Deduplication & Stock Deduction Rules

- **Cancelled status:** Both Shopee and TikTok use `"ยกเลิกแล้ว"`. Cancelled lines contribute `net_quantity = 0`.
- **Active lines (including Shopee refund-window statuses):** `net_quantity = max(quantity - returned_qty, 0)`. Never match active statuses by exact string equality because refund-window statuses embed dates.
- **Numeric coercion:** Coerce `quantity` and `returned_qty` defensively (spreadsheets may store numbers as text).
- **Idempotent Upsert:** Re-importing a file containing previously imported `order_id`s updates status/quantities in place (e.g., an active order later becoming `ยกเลิกแล้ว` or gaining `returned_qty > 0`), automatically updating both `COGS` and derived `Current Stock` with zero duplicate deductions.
- **Stock Ledger Integration:**
  - `Sale Line`s from an `Import Batch` with `affects_stock = true` and a resolved `stock_sku_id` automatically deduct `net_quantity` in `Current Stock`.
  - `Import Batch`es with `affects_stock = false` (e.g., historical monthly spreadsheets imported solely for cost analysis) contribute to `COGS` and `Estimated Revenue` without altering `Current Stock`.
  - For each `Stock SKU`, `Current Stock` is anchored at the latest `ยกมา` (`Opening Balance`) movement (`occurred_at` descending) and sums only movements and stock-affecting `Sale Line`s occurring on or after that anchor timestamp (see `docs/ARCHITECTURE.md` for boundary rules).
  - If stock-affecting `Sale Line`s resolve to a `Product` `(Product Code, Pattern)` but still lack a resolved `Color`, the stock view must display an explicit **"Unallocated color sold units"** badge for that `Product` so inventory discrepancies are never hidden.

---

## 5. Acceptance Criteria

- **A1.** User can create, search, edit, and deactivate `Product`s `(Product Code, Pattern)` and `Stock SKU`s `(Product Code, Pattern, Color)` with resized local photos stored in `images/`.
- **A2.** Importing a Shopee `.xlsx` (`orders`) and a TikTok `.xlsx` (`OrderSKUList`, skipping row 2) parses Thai and English headers with no manual spreadsheet editing.
- **A3.** SKU variants `3941(ช้าง)`, `3941 (ช้าง)`, `3941 ช้าง`, and `3941ช้าง` all resolve to `("3941", "ช้าง")`; digit-only SKUs resolve to `(code, "(none)")`.
- **A4.** Cancelled lines (`ยกเลิกแล้ว`) contribute `0` net units; active lines subtract `returned_qty` floored at `0`.
- **A5.** Re-importing an overlapping export updates changed statuses/returns in place without double-counting `Net Units Sold`, `COGS`, or stock deductions.
- **A6.** Unmatched `Seller SKU`s (~10% baseline), missing `Product`/`Unit Cost` rows, and unmatched `Color`s appear in **Needs Attention**; resolving them via Quick-Add, `SKU Alias`, or `Color Alias` updates `COGS` and `Current Stock` immediately.
- **A7.** Manual `Stock Movement`s (`ยกมา`, `ผลิต`, `ขาย`, `คืน`, `ปรับเพิ่ม`, `ปรับลด`) append to the ledger, support mistake voiding, and combine with stock-affecting Shopee/TikTok `Sale Line`s to compute `Current Stock` per `Stock SKU`.
- **A8.** Importing an `Import Batch` with `affects_stock = false` updates `COGS` and `Estimated Revenue` without changing `Current Stock`.
- **A9.** Dashboard accurately displays `Net Units Sold`, `COGS`, and `Estimated Revenue` by `Product` and `Channel`.
- **A10.** No buyer PII (names, phones, addresses) is ever stored in SQLite or rendered in the UI.
- **A11.** Backup produces a valid `.zip` containing the SQLite database and `images/`, and Restore recovers identical catalog, photos, sales, and stock state.
- **A12.** Pure core parsing, normalization, and calculation logic runs and passes automated tests on macOS; GitHub Actions builds a Windows `.exe` installer.

---

## 6. Edge Cases & Data-Quality Notes

- **Baseline volume:** ~510 TikTok + ~190 Shopee lines per month (~700 lines/month), growing across months.
- **~10% non-standard/blank SKUs:** Must route to **Needs Attention** rather than being dropped or guessed.
- **Rare patterns (e.g., `พื้น`):** Must work generically through user-added catalog entries.
- **Order-date edge cases:** Confirm exact `order_date` header names on real Shopee/TikTok sample files before implementing adapters; fall back cleanly to `Import Batch` date if a file lacks `order_date` when checking `ยกมา` stock-take cutoff.
