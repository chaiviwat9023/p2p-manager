import {
  DEFAULT_PATTERN,
  formatStandardSku,
  normalizeMatchKey,
  normalizePattern,
} from '../core/normalization';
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

function resolveSkuCodeValues(
  productCode: string,
  pattern: string,
  color: string,
  isCustomSku: boolean,
  customSkuCode?: string,
): { skuCode: string; skuCodeNorm: string; isCustomFlag: 0 | 1 } {
  if (isCustomSku) {
    const trimmed = String(customSkuCode ?? '').normalize('NFC').trim();
    const skuCodeNorm = normalizeMatchKey(trimmed);
    if (!skuCodeNorm) {
      throw new Error('กรุณาระบุรหัส SKU แบบกำหนดเอง');
    }
    return { skuCode: trimmed, skuCodeNorm, isCustomFlag: 1 };
  }

  const skuCode = formatStandardSku(productCode, pattern, color);
  const skuCodeNorm = normalizeMatchKey(skuCode);
  if (!skuCodeNorm) {
    throw new Error('ไม่สามารถสร้างรหัส SKU มาตรฐานได้');
  }
  return { skuCode, skuCodeNorm, isCustomFlag: 0 };
}

async function assertSkuCodeAvailable(
  skuCodeNorm: string,
  skuCode: string,
  excludeSkuIds: Set<number>,
  db: DbClient,
): Promise<void> {
  const conflicts = await db.select<{ id: number; sku_code: string }>(
    `SELECT id, sku_code
     FROM stock_skus
     WHERE sku_code_norm = ?`,
    [skuCodeNorm],
  );
  const conflict = conflicts.find((row) => !excludeSkuIds.has(row.id));
  if (conflict) {
    throw new Error(
      `รหัส SKU "${skuCode}" ซ้ำกับรายการที่มีอยู่แล้วในระบบ (${conflict.sku_code})`,
    );
  }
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
  const existing = await getProductById(id, db);
  if (!existing) {
    throw new Error(`Product ${id} not found`);
  }

  const nextProductCode =
    patch.product_code !== undefined
      ? normalizeProductCode(patch.product_code)
      : existing.product_code;
  const nextPattern =
    patch.pattern !== undefined
      ? normalizePattern(patch.pattern)
      : existing.pattern;

  const codeOrPatternChanged =
    nextProductCode !== existing.product_code || nextPattern !== existing.pattern;

  // Pre-compute and pre-validate all auto-managed child Stock SKU codes BEFORE writing anything
  let plannedAutoSkuUpdates: Array<{
    id: number;
    skuCode: string;
    skuCodeNorm: string;
  }> = [];

  if (codeOrPatternChanged) {
    const childSkus = await listStockSkus(id, db);
    const autoChildren = childSkus.filter((sku) => sku.is_custom_sku === 0);
    plannedAutoSkuUpdates = autoChildren.map((sku) => {
      const resolved = resolveSkuCodeValues(
        nextProductCode,
        nextPattern,
        sku.color,
        false,
      );
      return {
        id: sku.id,
        skuCode: resolved.skuCode,
        skuCodeNorm: resolved.skuCodeNorm,
      };
    });

    const autoChildIds = new Set(plannedAutoSkuUpdates.map((item) => item.id));
    const seenNorms = new Set<string>();
    for (const item of plannedAutoSkuUpdates) {
      if (seenNorms.has(item.skuCodeNorm)) {
        throw new Error(
          `ไม่สามารถอัปเดตสินค้าได้ เนื่องจากรหัส SKU "${item.skuCode}" ซ้ำกันในสินค้าเดียวกัน`,
        );
      }
      seenNorms.add(item.skuCodeNorm);
      await assertSkuCodeAvailable(item.skuCodeNorm, item.skuCode, autoChildIds, db);
    }
  }

  const sets: string[] = [];
  const params: unknown[] = [];

  if (patch.product_code !== undefined) {
    sets.push('product_code = ?');
    params.push(nextProductCode);
  }
  if (patch.pattern !== undefined) {
    await db.execute(`INSERT OR IGNORE INTO patterns (name) VALUES (?)`, [nextPattern]);
    sets.push('pattern = ?');
    params.push(nextPattern);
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

  for (const item of plannedAutoSkuUpdates) {
    await db.execute(
      `UPDATE stock_skus
       SET sku_code = ?,
           sku_code_norm = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
      [item.skuCode, item.skuCodeNorm, item.id],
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
      `SELECT id, product_id, color, sku_code, sku_code_norm, is_custom_sku,
              image_rel_path, low_stock_threshold, status, note, created_at, updated_at
       FROM stock_skus
       WHERE product_id = ?
       ORDER BY id ASC`,
      [productId],
    );
  }
  return db.select<StockSkuRow>(
    `SELECT id, product_id, color, sku_code, sku_code_norm, is_custom_sku,
            image_rel_path, low_stock_threshold, status, note, created_at, updated_at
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
       ss.sku_code,
       ss.sku_code_norm,
       ss.is_custom_sku,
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
    `SELECT id, product_id, color, sku_code, sku_code_norm, is_custom_sku,
            image_rel_path, low_stock_threshold, status, note, created_at, updated_at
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
    `SELECT id, product_id, color, sku_code, sku_code_norm, is_custom_sku,
            image_rel_path, low_stock_threshold, status, note, created_at, updated_at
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
  const product = await getProductById(input.product_id, db);
  if (!product) {
    throw new Error(`Product ${input.product_id} not found`);
  }

  const color = normalizeLabel(input.color, 'color');
  const imageRelPath = input.image_rel_path ?? null;
  const lowStockThreshold = input.low_stock_threshold ?? 5;
  if (!Number.isInteger(lowStockThreshold) || lowStockThreshold < 0) {
    throw new Error('low_stock_threshold must be a non-negative integer');
  }
  const status: ProductStatus = input.status ?? 'active';
  const note = (input.note ?? '').normalize('NFC').trim();

  const isCustomSku = Boolean(input.is_custom_sku);
  const { skuCode, skuCodeNorm, isCustomFlag } = resolveSkuCodeValues(
    product.product_code,
    product.pattern,
    color,
    isCustomSku,
    input.sku_code,
  );
  await assertSkuCodeAvailable(skuCodeNorm, skuCode, new Set(), db);

  await db.execute(`INSERT OR IGNORE INTO colors (name) VALUES (?)`, [color]);

  const res = await db.execute(
    `INSERT INTO stock_skus (
       product_id, color, sku_code, sku_code_norm, is_custom_sku,
       image_rel_path, low_stock_threshold, status, note
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.product_id,
      color,
      skuCode,
      skuCodeNorm,
      isCustomFlag,
      imageRelPath,
      lowStockThreshold,
      status,
      note,
    ],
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
  const existing = await getStockSkuById(id, db);
  if (!existing) {
    throw new Error(`Stock SKU ${id} not found`);
  }

  const sets: string[] = [];
  const params: unknown[] = [];

  const nextColor =
    patch.color !== undefined ? normalizeLabel(patch.color, 'color') : existing.color;
  const nextIsCustom =
    patch.is_custom_sku !== undefined
      ? patch.is_custom_sku
      : existing.is_custom_sku === 1;

  if (patch.color !== undefined) {
    await db.execute(`INSERT OR IGNORE INTO colors (name) VALUES (?)`, [nextColor]);
    sets.push('color = ?');
    params.push(nextColor);
  }

  const shouldRecomputeSku =
    patch.color !== undefined ||
    patch.is_custom_sku !== undefined ||
    patch.sku_code !== undefined;

  if (shouldRecomputeSku) {
    const product = await getProductById(existing.product_id, db);
    if (!product) {
      throw new Error(`Product ${existing.product_id} not found`);
    }

    const customCodeInput =
      patch.sku_code !== undefined ? patch.sku_code : existing.sku_code;
    const { skuCode, skuCodeNorm, isCustomFlag } = resolveSkuCodeValues(
      product.product_code,
      product.pattern,
      nextColor,
      nextIsCustom,
      customCodeInput,
    );

    await assertSkuCodeAvailable(skuCodeNorm, skuCode, new Set([id]), db);

    sets.push('sku_code = ?', 'sku_code_norm = ?', 'is_custom_sku = ?');
    params.push(skuCode, skuCodeNorm, isCustomFlag);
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

export async function deleteChannel(
  name: string,
  db: DbClient = dbClient,
): Promise<void> {
  const normalized = normalizeLabel(name, 'channel');
  const [batchRefs, lineRefs, moveRefs, aliasRefs] = await Promise.all([
    db.select<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM import_batches WHERE channel = ?`,
      [normalized],
    ),
    db.select<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM sale_lines WHERE channel = ?`,
      [normalized],
    ),
    db.select<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM stock_movements WHERE channel = ?`,
      [normalized],
    ),
    db.select<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM sku_aliases WHERE channel = ?`,
      [normalized],
    ),
  ]);

  const totalRefs =
    (batchRefs[0]?.cnt ?? 0) +
    (lineRefs[0]?.cnt ?? 0) +
    (moveRefs[0]?.cnt ?? 0) +
    (aliasRefs[0]?.cnt ?? 0);

  if (totalRefs > 0) {
    throw new Error(
      `ไม่สามารถลบช่องทางขาย "${normalized}" ได้ เนื่องจากมีข้อมูลการขาย สต็อก หรือกฎ SKU Alias ใช้งานอยู่ (${totalRefs} รายการ)`,
    );
  }

  await db.execute(`DELETE FROM channels WHERE name = ?`, [normalized]);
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

export async function deletePattern(
  name: string,
  db: DbClient = dbClient,
): Promise<void> {
  const normalized = normalizePattern(name);
  if (normalized === DEFAULT_PATTERN) {
    throw new Error(`ไม่สามารถลบลายมาตรฐาน "${DEFAULT_PATTERN}" ได้`);
  }

  const refs = await db.select<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM products WHERE pattern = ?`,
    [normalized],
  );
  const cnt = refs[0]?.cnt ?? 0;
  if (cnt > 0) {
    throw new Error(
      `ไม่สามารถลบลาย "${normalized}" ได้ เนื่องจากมีสินค้า ${cnt} รายการกำลังใช้งานอยู่`,
    );
  }

  await db.execute(`DELETE FROM patterns WHERE name = ?`, [normalized]);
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

export async function deleteColor(
  name: string,
  db: DbClient = dbClient,
): Promise<void> {
  const normalized = normalizeLabel(name, 'color');
  const refs = await db.select<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM stock_skus WHERE color = ?`,
    [normalized],
  );
  const cnt = refs[0]?.cnt ?? 0;
  if (cnt > 0) {
    throw new Error(
      `ไม่สามารถลบสี "${normalized}" ได้ เนื่องจากมี SKU สต็อก ${cnt} รายการกำลังใช้งานอยู่`,
    );
  }

  await db.execute(`DELETE FROM colors WHERE name = ?`, [normalized]);
}
