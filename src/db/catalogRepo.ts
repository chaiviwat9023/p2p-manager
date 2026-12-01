import { normalizePattern } from '../core/normalization';
import { dbClient, type DbClient } from './client';
import type {
  ChannelRow,
  ColorRow,
  CreateProductInput,
  CreateStockSkuInput,
  PatternRow,
  ProductRow,
  ProductStatus,
  StockSkuRow,
  StockSkuWithProduct,
  UpdateProductInput,
  UpdateStockSkuInput,
} from './types';

function normalizeProductCode(code: string): string {
  const normalized = String(code ?? '').normalize('NFC').trim();
  if (!normalized) {
    throw new Error('product_code must not be empty');
  }
  return normalized;
}

function normalizeLabel(value: string, fieldName: string): string {
  const normalized = String(value ?? '').normalize('NFC').trim();
  if (!normalized) {
    throw new Error(`${fieldName} must not be empty`);
  }
  return normalized;
}

export async function listProducts(
  includeInactive = true,
  db: DbClient = dbClient,
): Promise<ProductRow[]> {
  if (includeInactive) {
    return db.select<ProductRow>(
      `SELECT id, product_code, pattern, name, unit_cost, sale_price, status, note, created_at, updated_at
       FROM products
       ORDER BY product_code ASC, pattern ASC`,
    );
  }
  return db.select<ProductRow>(
    `SELECT id, product_code, pattern, name, unit_cost, sale_price, status, note, created_at, updated_at
     FROM products
     WHERE status = 'active'
     ORDER BY product_code ASC, pattern ASC`,
  );
}

export async function getProductById(
  id: number,
  db: DbClient = dbClient,
): Promise<ProductRow | null> {
  const rows = await db.select<ProductRow>(
    `SELECT id, product_code, pattern, name, unit_cost, sale_price, status, note, created_at, updated_at
     FROM products
     WHERE id = ?`,
    [id],
  );
  return rows[0] ?? null;
}

export async function getProductByCodePattern(
  productCode: string,
  pattern: string,
  db: DbClient = dbClient,
): Promise<ProductRow | null> {
  const code = normalizeProductCode(productCode);
  const pat = normalizePattern(pattern);
  const rows = await db.select<ProductRow>(
    `SELECT id, product_code, pattern, name, unit_cost, sale_price, status, note, created_at, updated_at
     FROM products
     WHERE product_code = ? AND pattern = ?`,
    [code, pat],
  );
  return rows[0] ?? null;
}

export async function createProduct(
  input: CreateProductInput,
  db: DbClient = dbClient,
): Promise<ProductRow> {
  const productCode = normalizeProductCode(input.product_code);
  const pattern = normalizePattern(input.pattern);
  const name = (input.name ?? '').normalize('NFC').trim();
  const unitCost = input.unit_cost ?? null;
  const salePrice = input.sale_price ?? null;
  const status: ProductStatus = input.status ?? 'active';
  const note = (input.note ?? '').normalize('NFC').trim();

  await db.execute(`INSERT OR IGNORE INTO patterns (name) VALUES (?)`, [pattern]);

  const res = await db.execute(
    `INSERT INTO products (product_code, pattern, name, unit_cost, sale_price, status, note)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [productCode, pattern, name, unitCost, salePrice, status, note],
  );

  const created = await getProductById(res.last_insert_rowid, db);
  if (!created) {
    throw new Error('Failed to load created product');
  }
  return created;
}

export async function updateProduct(
  id: number,
  patch: UpdateProductInput,
  db: DbClient = dbClient,
): Promise<ProductRow> {
  const sets: string[] = [];
  const params: unknown[] = [];

  if (patch.product_code !== undefined) {
    sets.push('product_code = ?');
    params.push(normalizeProductCode(patch.product_code));
  }
  if (patch.pattern !== undefined) {
    const pattern = normalizePattern(patch.pattern);
    await db.execute(`INSERT OR IGNORE INTO patterns (name) VALUES (?)`, [pattern]);
    sets.push('pattern = ?');
    params.push(pattern);
  }
  if (patch.name !== undefined) {
    sets.push('name = ?');
    params.push(patch.name.normalize('NFC').trim());
  }
  if (patch.unit_cost !== undefined) {
    sets.push('unit_cost = ?');
    params.push(patch.unit_cost);
  }
  if (patch.sale_price !== undefined) {
    sets.push('sale_price = ?');
    params.push(patch.sale_price);
  }
  if (patch.status !== undefined) {
    sets.push('status = ?');
    params.push(patch.status);
  }
  if (patch.note !== undefined) {
    sets.push('note = ?');
    params.push(patch.note.normalize('NFC').trim());
  }

  if (sets.length > 0) {
    sets.push("updated_at = datetime('now')");
    params.push(id);
    await db.execute(
      `UPDATE products SET ${sets.join(', ')} WHERE id = ?`,
      params,
    );
  }

  const updated = await getProductById(id, db);
  if (!updated) {
    throw new Error(`Product ${id} not found`);
  }
  return updated;
}

export async function setProductStatus(
  id: number,
  status: ProductStatus,
  db: DbClient = dbClient,
): Promise<ProductRow> {
  return updateProduct(id, { status }, db);
}

export async function listStockSkus(
  productId?: number,
  db: DbClient = dbClient,
): Promise<StockSkuRow[]> {
  if (productId !== undefined) {
    return db.select<StockSkuRow>(
      `SELECT id, product_id, color, image_rel_path, low_stock_threshold, status, note, created_at, updated_at
       FROM stock_skus
       WHERE product_id = ?
       ORDER BY id ASC`,
      [productId],
    );
  }
  return db.select<StockSkuRow>(
    `SELECT id, product_id, color, image_rel_path, low_stock_threshold, status, note, created_at, updated_at
     FROM stock_skus
     ORDER BY product_id ASC, id ASC`,
  );
}

export async function listStockSkusWithProduct(
  db: DbClient = dbClient,
): Promise<StockSkuWithProduct[]> {
  return db.select<StockSkuWithProduct>(
    `SELECT
       ss.id,
       ss.product_id,
       ss.color,
       ss.image_rel_path,
       ss.low_stock_threshold,
       ss.status,
       ss.note,
       ss.created_at,
       ss.updated_at,
       p.product_code,
       p.pattern,
       p.name AS product_name,
       p.unit_cost,
       p.sale_price,
       p.status AS product_status
     FROM stock_skus ss
     JOIN products p ON p.id = ss.product_id
     ORDER BY p.product_code ASC, p.pattern ASC, ss.color ASC`,
  );
}

export async function getStockSkuById(
  id: number,
  db: DbClient = dbClient,
): Promise<StockSkuRow | null> {
  const rows = await db.select<StockSkuRow>(
    `SELECT id, product_id, color, image_rel_path, low_stock_threshold, status, note, created_at, updated_at
     FROM stock_skus
     WHERE id = ?`,
    [id],
  );
  return rows[0] ?? null;
}

export async function getStockSkuByProductAndColor(
  productId: number,
  color: string,
  db: DbClient = dbClient,
): Promise<StockSkuRow | null> {
  const normalizedColor = normalizeLabel(color, 'color');
  const rows = await db.select<StockSkuRow>(
    `SELECT id, product_id, color, image_rel_path, low_stock_threshold, status, note, created_at, updated_at
     FROM stock_skus
     WHERE product_id = ? AND color = ?`,
    [productId, normalizedColor],
  );
  return rows[0] ?? null;
}

export async function createStockSku(
  input: CreateStockSkuInput,
  db: DbClient = dbClient,
): Promise<StockSkuRow> {
  const color = normalizeLabel(input.color, 'color');
  const imageRelPath = input.image_rel_path ?? null;
  const lowStockThreshold = input.low_stock_threshold ?? 5;
  if (!Number.isInteger(lowStockThreshold) || lowStockThreshold < 0) {
    throw new Error('low_stock_threshold must be a non-negative integer');
  }
  const status: ProductStatus = input.status ?? 'active';
  const note = (input.note ?? '').normalize('NFC').trim();

  await db.execute(`INSERT OR IGNORE INTO colors (name) VALUES (?)`, [color]);

  const res = await db.execute(
    `INSERT INTO stock_skus (product_id, color, image_rel_path, low_stock_threshold, status, note)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [input.product_id, color, imageRelPath, lowStockThreshold, status, note],
  );

  const created = await getStockSkuById(res.last_insert_rowid, db);
  if (!created) {
    throw new Error('Failed to load created stock SKU');
  }
  return created;
}

export async function updateStockSku(
  id: number,
  patch: UpdateStockSkuInput,
  db: DbClient = dbClient,
): Promise<StockSkuRow> {
  const sets: string[] = [];
  const params: unknown[] = [];

  if (patch.color !== undefined) {
    const color = normalizeLabel(patch.color, 'color');
    await db.execute(`INSERT OR IGNORE INTO colors (name) VALUES (?)`, [color]);
    sets.push('color = ?');
    params.push(color);
  }
  if (patch.image_rel_path !== undefined) {
    sets.push('image_rel_path = ?');
    params.push(patch.image_rel_path);
  }
  if (patch.low_stock_threshold !== undefined) {
    if (!Number.isInteger(patch.low_stock_threshold) || patch.low_stock_threshold < 0) {
      throw new Error('low_stock_threshold must be a non-negative integer');
    }
    sets.push('low_stock_threshold = ?');
    params.push(patch.low_stock_threshold);
  }
  if (patch.status !== undefined) {
    sets.push('status = ?');
    params.push(patch.status);
  }
  if (patch.note !== undefined) {
    sets.push('note = ?');
    params.push(patch.note.normalize('NFC').trim());
  }

  if (sets.length > 0) {
    sets.push("updated_at = datetime('now')");
    params.push(id);
    await db.execute(
      `UPDATE stock_skus SET ${sets.join(', ')} WHERE id = ?`,
      params,
    );
  }

  const updated = await getStockSkuById(id, db);
  if (!updated) {
    throw new Error(`Stock SKU ${id} not found`);
  }
  return updated;
}

export async function listChannels(db: DbClient = dbClient): Promise<string[]> {
  const rows = await db.select<ChannelRow>(
    `SELECT name FROM channels ORDER BY name ASC`,
  );
  return rows.map((r) => r.name);
}

export async function addChannel(
  name: string,
  db: DbClient = dbClient,
): Promise<string> {
  const normalized = normalizeLabel(name, 'channel');
  await db.execute(`INSERT OR IGNORE INTO channels (name) VALUES (?)`, [normalized]);
  return normalized;
}

export async function listPatterns(db: DbClient = dbClient): Promise<string[]> {
  const rows = await db.select<PatternRow>(
    `SELECT name, created_at FROM patterns ORDER BY created_at ASC, name ASC`,
  );
  return rows.map((r) => r.name);
}

export async function addPattern(
  name: string,
  db: DbClient = dbClient,
): Promise<string> {
  const normalized = normalizePattern(name);
  await db.execute(`INSERT OR IGNORE INTO patterns (name) VALUES (?)`, [normalized]);
  return normalized;
}

export async function listColors(db: DbClient = dbClient): Promise<string[]> {
  const rows = await db.select<ColorRow>(
    `SELECT name, created_at FROM colors ORDER BY created_at ASC, name ASC`,
  );
  return rows.map((r) => r.name);
}

export async function addColor(
  name: string,
  db: DbClient = dbClient,
): Promise<string> {
  const normalized = normalizeLabel(name, 'color');
  await db.execute(`INSERT OR IGNORE INTO colors (name) VALUES (?)`, [normalized]);
  return normalized;
}
