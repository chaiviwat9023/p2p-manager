-- P2P Manager — Initial SQLite Schema & Seed Data
-- Matches docs/ARCHITECTURE.md §3 with idempotent IF NOT EXISTS / INSERT OR IGNORE.

PRAGMA foreign_keys = ON;

-- 1. Reference tables (seeded on migration 001; extensible in UI)
CREATE TABLE IF NOT EXISTS channels (
  name TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS patterns (
  name TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS colors (
  name TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Seed reference data
INSERT OR IGNORE INTO channels (name) VALUES
  ('Facebook'),
  ('Shopee'),
  ('TikTok');

INSERT OR IGNORE INTO patterns (name) VALUES
  ('(none)'),
  ('ช้าง'),
  ('ริ้ว'),
  ('ดอก'),
  ('พื้น');

INSERT OR IGNORE INTO colors (name) VALUES
  ('ขาว'),
  ('ดำ'),
  ('น้ำตาล'),
  ('แดง'),
  ('น้ำเงิน'),
  ('ฟ้า'),
  ('เขียว');

-- 2. Two-level Catalog
-- Level 1: Cost & Price key = (product_code, pattern)
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_code TEXT NOT NULL,
  pattern TEXT NOT NULL REFERENCES patterns(name) ON UPDATE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  unit_cost REAL,                        -- nullable until user sets cost
  sale_price REAL,                       -- optional Catalog Sale Price
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (product_code, pattern)
);

-- Level 2: Inventory & Photo key = (product_code, pattern, color)
CREATE TABLE IF NOT EXISTS stock_skus (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  color TEXT NOT NULL REFERENCES colors(name) ON UPDATE CASCADE,
  image_rel_path TEXT,                   -- e.g. 'images/sku_42.webp'
  low_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (product_id, color)
);

-- 3. Teachable Matching Rules (Needs Attention resolution memory)
CREATE TABLE IF NOT EXISTS sku_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT REFERENCES channels(name), -- NULL = applies to all channels
  match_type TEXT NOT NULL CHECK (match_type IN ('seller_sku', 'product_name')),
  raw_value_norm TEXT NOT NULL,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sku_aliases_unique
  ON sku_aliases(COALESCE(channel, '*'), match_type, raw_value_norm);

CREATE TABLE IF NOT EXISTS color_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  raw_variation_norm TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL REFERENCES colors(name) ON UPDATE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 4. Marketplace Import Batches & Idempotent Sale Lines
CREATE TABLE IF NOT EXISTS import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_type TEXT NOT NULL DEFAULT 'xlsx_upload' CHECK (source_type IN ('xlsx_upload', 'api_sync')),
  channel TEXT NOT NULL REFERENCES channels(name),
  period_label TEXT NOT NULL,            -- e.g. '2026-05'
  filename TEXT,                         -- nullable for api_sync batches
  affects_stock INTEGER NOT NULL DEFAULT 1 CHECK (affects_stock IN (0, 1)),
  row_count INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sale_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_batch_id INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  last_batch_id INTEGER NOT NULL REFERENCES import_batches(id),
  channel TEXT NOT NULL REFERENCES channels(name),
  order_id TEXT NOT NULL,
  line_key TEXT NOT NULL,                -- deterministic per-order disambiguator:
                                         -- normalized(seller_sku|variation_raw)#<occurrence_index>
  external_line_id TEXT,                 -- nullable: reserved for Shopee order_item_id/model_id or TikTok order_line_id in Phase 4 API sync
  order_date TEXT,                       -- ISO-8601 when present in export; fallback to batch date for stock cutoff
  order_status_raw TEXT NOT NULL,
  is_cancelled INTEGER NOT NULL CHECK (is_cancelled IN (0, 1)),
  seller_sku_raw TEXT,
  product_name_raw TEXT NOT NULL,
  variation_raw TEXT,
  parsed_code TEXT,
  parsed_pattern TEXT NOT NULL DEFAULT '(none)',
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  returned_qty INTEGER NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  net_quantity INTEGER NOT NULL CHECK (net_quantity >= 0),
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  stock_sku_id INTEGER REFERENCES stock_skus(id) ON DELETE SET NULL,
  unit_cost_snapshot REAL,               -- populated from Product.unit_cost when matched/resolved so historical COGS stays immutable
  manual_product_override INTEGER NOT NULL DEFAULT 0 CHECK (manual_product_override IN (0, 1)),
  manual_color_override INTEGER NOT NULL DEFAULT 0 CHECK (manual_color_override IN (0, 1)),
  -- Reserved for Phase 2 profit module (leave NULL in MVP)
  net_revenue REAL,
  platform_fees REAL,
  currency TEXT NOT NULL DEFAULT 'THB',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (channel, order_id, line_key)
);

CREATE INDEX IF NOT EXISTS idx_sale_lines_product ON sale_lines(product_id);
CREATE INDEX IF NOT EXISTS idx_sale_lines_stock_sku ON sale_lines(stock_sku_id);
CREATE INDEX IF NOT EXISTS idx_sale_lines_last_batch ON sale_lines(last_batch_id);
CREATE INDEX IF NOT EXISTS idx_sale_lines_external
  ON sale_lines(channel, order_id, external_line_id)
  WHERE external_line_id IS NOT NULL;

-- 5. Append-Only Manual Stock Movements
CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stock_sku_id INTEGER NOT NULL REFERENCES stock_skus(id) ON DELETE RESTRICT,
  movement_type TEXT NOT NULL CHECK (
    movement_type IN ('ยกมา', 'ผลิต', 'ขาย', 'คืน', 'ปรับเพิ่ม', 'ปรับลด')
  ),
  quantity INTEGER NOT NULL CHECK (quantity > 0), -- always entered positive
  sign INTEGER NOT NULL CHECK (sign IN (-1, 1)),  -- derived from movement_type
  channel TEXT REFERENCES channels(name),         -- required when movement_type = 'ขาย'
  occurred_at TEXT NOT NULL,                      -- ISO-8601 timestamp
  note TEXT NOT NULL DEFAULT '',
  voided_at TEXT,                                 -- non-NULL = soft-voided mistake
  void_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (movement_type != 'ขาย' OR channel IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_sku_time
  ON stock_movements(stock_sku_id, occurred_at)
  WHERE voided_at IS NULL;

-- 6. Derived Ledger & Stock Views
-- Unified read-only ledger combining manual movements and stock-affecting marketplace sales
CREATE VIEW IF NOT EXISTS v_stock_ledger AS
SELECT
  'manual' AS source_type,
  sm.id AS source_id,
  sm.stock_sku_id,
  sm.movement_type,
  sm.channel,
  (sm.quantity * sm.sign) AS signed_qty,
  sm.occurred_at,
  sm.note
FROM stock_movements sm
WHERE sm.voided_at IS NULL

UNION ALL

SELECT
  'marketplace' AS source_type,
  sl.id AS source_id,
  sl.stock_sku_id,
  'ขาย' AS movement_type,
  sl.channel,
  -sl.net_quantity AS signed_qty,
  COALESCE(sl.order_date, ib.imported_at) AS occurred_at,
  sl.order_id AS note
FROM sale_lines sl
JOIN import_batches ib ON ib.id = sl.last_batch_id
WHERE sl.stock_sku_id IS NOT NULL
  AND sl.net_quantity > 0
  AND ib.affects_stock = 1;

-- Current Stock anchored to each Stock SKU's latest Opening Balance ('ยกมา')
CREATE VIEW IF NOT EXISTS v_current_stock AS
WITH latest_opening AS (
  SELECT
    stock_sku_id,
    MAX(occurred_at) AS opening_at
  FROM stock_movements
  WHERE voided_at IS NULL
    AND movement_type = 'ยกมา'
  GROUP BY stock_sku_id
)
SELECT
  ss.id AS stock_sku_id,
  ss.product_id,
  p.product_code,
  p.pattern,
  ss.color,
  ss.low_stock_threshold,
  COALESCE(SUM(
    CASE
      WHEN lo.opening_at IS NULL OR vl.occurred_at >= lo.opening_at
        THEN vl.signed_qty
      ELSE 0
    END
  ), 0) AS current_stock,
  lo.opening_at AS last_opening_at
FROM stock_skus ss
JOIN products p ON p.id = ss.product_id
LEFT JOIN latest_opening lo ON lo.stock_sku_id = ss.id
LEFT JOIN v_stock_ledger vl ON vl.stock_sku_id = ss.id
GROUP BY ss.id;
