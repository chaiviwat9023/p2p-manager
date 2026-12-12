import { z } from 'zod';
import {
  formatStandardSku,
  normalizeMatchKey,
  normalizePattern,
} from '../../src/core/normalization';
import type { ProductStatus } from '../../src/core/types';
import {
  ApiError,
  VersionConflictError,
  isSqliteForeignKeyError,
  isSqliteUniqueError,
} from '../lib/errors';

const ProductStatusSchema = z.enum(['active', 'inactive']);

const ProductRowSchema = z.object({
  id: z.number().int().positive(),
  product_code: z.string(),
  pattern: z.string(),
  name: z.string(),
  unit_cost: z.number().nullable(),
  sale_price: z.number().nullable(),
  status: ProductStatusSchema,
  note: z.string(),
  version: z.number().int().positive(),
  created_by: z.number().int().positive().nullable(),
  updated_by: z.number().int().positive().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export type ProductRow = z.infer<typeof ProductRowSchema>;

const StockSkuRowSchema = z.object({
  id: z.number().int().positive(),
  product_id: z.number().int().positive(),
  color: z.string(),
  sku_code: z.string(),
  sku_code_norm: z.string(),
  is_custom_sku: z.number().int(),
  image_rel_path: z.string().nullable(),
  low_stock_threshold: z.number().int(),
  status: ProductStatusSchema,
  note: z.string(),
  version: z.number().int().positive(),
  created_by: z.number().int().positive().nullable(),
  updated_by: z.number().int().positive().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export type StockSkuRow = z.infer<typeof StockSkuRowSchema>;

const StockSkuWithProductSchema = StockSkuRowSchema.extend({
  product_code: z.string(),
  pattern: z.string(),
  product_name: z.string(),
  unit_cost: z.number().nullable(),
  sale_price: z.number().nullable(),
  product_status: ProductStatusSchema,
});

export type StockSkuWithProduct = z.infer<typeof StockSkuWithProductSchema>;

const DisplayNameRowSchema = z.object({
  display_name: z.string(),
});

const SkuConflictRowSchema = z.object({
  id: z.number().int().positive(),
  sku_code: z.string(),
});

export interface CreateProductInput {
  product_code: string;
  pattern?: string;
  name?: string;
  unit_cost?: number | null;
  sale_price?: number | null;
  status?: ProductStatus;
  note?: string;
}

export interface CreateProductWithSkusInput {
  product: CreateProductInput;
  colors: string[];
  low_stock_threshold?: number;
}

export interface UpdateProductInput {
  version: number;
  product_code?: string;
  pattern?: string;
  name?: string;
  unit_cost?: number | null;
  sale_price?: number | null;
  status?: ProductStatus;
  note?: string;
}

export interface CreateStockSkuInput {
  product_id: number;
  color: string;
  sku_code?: string;
  is_custom_sku?: boolean;
  image_rel_path?: string | null;
  low_stock_threshold?: number;
  status?: ProductStatus;
  note?: string;
}

export interface UpdateStockSkuInput {
  version: number;
  color?: string;
  sku_code?: string;
  is_custom_sku?: boolean;
  image_rel_path?: string | null;
  low_stock_threshold?: number;
  status?: ProductStatus;
  note?: string;
}

const PRODUCT_COLUMNS = `
  id, product_code, pattern, name, unit_cost, sale_price, status, note,
  version, created_by, updated_by, created_at, updated_at
`;

const STOCK_SKU_COLUMNS = `
  id, product_id, color, sku_code, sku_code_norm, is_custom_sku,
  image_rel_path, low_stock_threshold, status, note,
  version, created_by, updated_by, created_at, updated_at
`;

function parseRows<T>(rows: unknown[], schema: z.ZodType<T>): T[] {
  const parsed: T[] = [];
  for (const row of rows) {
    const result = schema.safeParse(row);
    if (result.success) {
      parsed.push(result.data);
    }
  }
  return parsed;
}

function parseRow<T>(row: unknown, schema: z.ZodType<T>): T | null {
  if (row === null || row === undefined) {
    return null;
  }
  const result = schema.safeParse(row);
  return result.success ? result.data : null;
}

function getErrorText(err: unknown): string {
  if (err instanceof Error) {
    const causeText = err.cause instanceof Error ? ` ${err.cause.message}` : '';
    return `${err.message}${causeText}`;
  }
  return String(err);
}

function normalizeProductCode(code: string): string {
  const normalized = code.normalize('NFC').trim();
  if (!normalized) {
    throw new ApiError({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'product_code must not be empty.',
    });
  }
  return normalized;
}

function normalizeLabel(value: string, fieldName: string): string {
  const normalized = value.normalize('NFC').trim();
  if (!normalized) {
    throw new ApiError({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: `${fieldName} must not be empty.`,
    });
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
    const trimmed = (customSkuCode ?? '').normalize('NFC').trim();
    const skuCodeNorm = normalizeMatchKey(trimmed);
    if (!skuCodeNorm) {
      throw new ApiError({
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'Custom SKU code must not be empty.',
      });
    }
    return { skuCode: trimmed, skuCodeNorm, isCustomFlag: 1 };
  }

  const skuCode = formatStandardSku(productCode, pattern, color);
  const skuCodeNorm = normalizeMatchKey(skuCode);
  if (!skuCodeNorm) {
    throw new ApiError({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Unable to generate standard SKU code.',
    });
  }
  return { skuCode, skuCodeNorm, isCustomFlag: 0 };
}

async function getUserDisplayName(
  db: D1Database,
  userId: number | null,
): Promise<string | null> {
  if (userId === null) {
    return null;
  }
  const row = await db
    .prepare(`SELECT display_name FROM users WHERE id = ?`)
    .bind(userId)
    .first();
  const parsed = parseRow(row, DisplayNameRowSchema);
  return parsed?.display_name ?? null;
}

async function assertSkuCodeAvailable(
  db: D1Database,
  skuCodeNorm: string,
  skuCode: string,
  excludeSkuIds: ReadonlySet<number>,
): Promise<void> {
  const { results } = await db
    .prepare(
      `SELECT id, sku_code
       FROM stock_skus
       WHERE sku_code_norm = ?`,
    )
    .bind(skuCodeNorm)
    .all();

  const conflicts = parseRows(results, SkuConflictRowSchema);
  const conflict = conflicts.find((row) => !excludeSkuIds.has(row.id));
  if (conflict) {
    throw new ApiError({
      status: 409,
      code: 'DUPLICATE_SKU',
      message: `SKU code "${skuCode}" conflicts with existing SKU "${conflict.sku_code}".`,
    });
  }
}

export async function listProducts(
  db: D1Database,
  includeInactive = true,
): Promise<ProductRow[]> {
  const sql = includeInactive
    ? `SELECT ${PRODUCT_COLUMNS}
       FROM products
       ORDER BY product_code ASC, pattern ASC`
    : `SELECT ${PRODUCT_COLUMNS}
       FROM products
       WHERE status = 'active'
       ORDER BY product_code ASC, pattern ASC`;

  const { results } = await db.prepare(sql).all();
  return parseRows(results, ProductRowSchema);
}

export async function getProductById(
  db: D1Database,
  id: number,
): Promise<ProductRow | null> {
  const row = await db
    .prepare(`SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = ?`)
    .bind(id)
    .first();
  return parseRow(row, ProductRowSchema);
}

export async function getProductByCodePattern(
  db: D1Database,
  productCode: string,
  pattern: string,
): Promise<ProductRow | null> {
  const code = normalizeProductCode(productCode);
  const pat = normalizePattern(pattern);
  const row = await db
    .prepare(
      `SELECT ${PRODUCT_COLUMNS}
       FROM products
       WHERE product_code = ? AND pattern = ?`,
    )
    .bind(code, pat)
    .first();
  return parseRow(row, ProductRowSchema);
}

export async function createProduct(
  db: D1Database,
  input: CreateProductInput,
  actorId: number,
): Promise<ProductRow> {
  const productCode = normalizeProductCode(input.product_code);
  const pattern = normalizePattern(input.pattern);
  const name = (input.name ?? '').normalize('NFC').trim();
  const unitCost = input.unit_cost ?? null;
  const salePrice = input.sale_price ?? null;
  const status: ProductStatus = input.status ?? 'active';
  const note = (input.note ?? '').normalize('NFC').trim();

  let batchResults: D1Result[];
  try {
    batchResults = await db.batch([
      db
        .prepare(`INSERT OR IGNORE INTO patterns (name) VALUES (?)`)
        .bind(pattern),
      db
        .prepare(
          `INSERT INTO products (
             product_code, pattern, name, unit_cost, sale_price, status, note,
             created_by, updated_by
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          productCode,
          pattern,
          name,
          unitCost,
          salePrice,
          status,
          note,
          actorId,
          actorId,
        ),
    ]);
  } catch (err) {
    if (isSqliteUniqueError(err)) {
      throw new ApiError({
        status: 409,
        code: 'CONFLICT',
        message: `Product "${productCode}" with pattern "${pattern}" already exists.`,
      });
    }
    throw err;
  }

  const insertResult = batchResults[1];
  const createdId = insertResult?.meta.last_row_id;
  const created =
    typeof createdId === 'number' && createdId > 0
      ? await getProductById(db, createdId)
      : await getProductByCodePattern(db, productCode, pattern);

  if (!created) {
    throw new ApiError({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Failed to load created product.',
    });
  }
  return created;
}

export async function createProductWithSkus(
  db: D1Database,
  input: CreateProductWithSkusInput,
  actorId: number,
): Promise<{ product: ProductRow; skus: StockSkuRow[] }> {
  const productCode = normalizeProductCode(input.product.product_code);
  const pattern = normalizePattern(input.product.pattern);
  const name = (input.product.name ?? '').normalize('NFC').trim();
  const unitCost = input.product.unit_cost ?? null;
  const salePrice = input.product.sale_price ?? null;
  const status: ProductStatus = input.product.status ?? 'active';
  const note = (input.product.note ?? '').normalize('NFC').trim();
  const lowStockThreshold = input.low_stock_threshold ?? 5;

  if (input.colors.length === 0) {
    throw new ApiError({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'At least one color is required.',
    });
  }

  const plannedSkus: Array<{
    color: string;
    skuCode: string;
    skuCodeNorm: string;
  }> = [];
  const seenColors = new Set<string>();
  const seenSkuNorms = new Set<string>();

  for (const rawColor of input.colors) {
    const color = normalizeLabel(rawColor, 'color');
    if (seenColors.has(color)) {
      throw new ApiError({
        status: 409,
        code: 'DUPLICATE_SKU',
        message: `Duplicate color "${color}" in batch request.`,
      });
    }
    seenColors.add(color);

    const { skuCode, skuCodeNorm } = resolveSkuCodeValues(
      productCode,
      pattern,
      color,
      false,
    );
    if (seenSkuNorms.has(skuCodeNorm)) {
      throw new ApiError({
        status: 409,
        code: 'DUPLICATE_SKU',
        message: `Duplicate SKU code "${skuCode}" in batch request.`,
      });
    }
    seenSkuNorms.add(skuCodeNorm);

    plannedSkus.push({ color, skuCode, skuCodeNorm });
  }

  const statements: D1PreparedStatement[] = [
    db
      .prepare(`INSERT OR IGNORE INTO patterns (name) VALUES (?)`)
      .bind(pattern),
    ...plannedSkus.map((item) =>
      db
        .prepare(`INSERT OR IGNORE INTO colors (name) VALUES (?)`)
        .bind(item.color),
    ),
    db
      .prepare(
        `INSERT INTO products (
           product_code, pattern, name, unit_cost, sale_price, status, note,
           created_by, updated_by
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        productCode,
        pattern,
        name,
        unitCost,
        salePrice,
        status,
        note,
        actorId,
        actorId,
      ),
    ...plannedSkus.map((item) =>
      db
        .prepare(
          `INSERT INTO stock_skus (
             product_id, color, sku_code, sku_code_norm, is_custom_sku,
             image_rel_path, low_stock_threshold, status, note,
             created_by, updated_by
           )
           VALUES (
             (SELECT id FROM products WHERE product_code = ? AND pattern = ?),
             ?, ?, ?, 0, NULL, ?, ?, '', ?, ?
           )`,
        )
        .bind(
          productCode,
          pattern,
          item.color,
          item.skuCode,
          item.skuCodeNorm,
          lowStockThreshold,
          status,
          actorId,
          actorId,
        ),
    ),
  ];

  try {
    await db.batch(statements);
  } catch (err) {
    if (isSqliteUniqueError(err)) {
      const msg = getErrorText(err);
      if (msg.includes('products.product_code')) {
        throw new ApiError({
          status: 409,
          code: 'DUPLICATE_SKU',
          message: `Product "${productCode}" with pattern "${pattern}" already exists.`,
        });
      }
      throw new ApiError({
        status: 409,
        code: 'DUPLICATE_SKU',
        message: 'One or more generated Stock SKU codes already exist.',
      });
    }
    throw err;
  }

  const product = await getProductByCodePattern(db, productCode, pattern);
  if (!product) {
    throw new ApiError({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Failed to load created product.',
    });
  }

  const skus = await listStockSkus(db, product.id);
  return { product, skus };
}

export async function updateProduct(
  db: D1Database,
  id: number,
  patch: UpdateProductInput,
  actorId: number,
): Promise<ProductRow> {
  const existing = await getProductById(db, id);
  if (!existing) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Product ${id} not found.`,
    });
  }

  if (existing.version !== patch.version) {
    const updatedByName = await getUserDisplayName(
      db,
      existing.updated_by ?? existing.created_by,
    );
    throw new VersionConflictError({ latest: existing, updatedByName });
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
    nextProductCode !== existing.product_code ||
    nextPattern !== existing.pattern;

  const shouldBackfillUnitCost =
    patch.unit_cost !== undefined &&
    patch.unit_cost !== null &&
    patch.unit_cost !== existing.unit_cost;

  let plannedAutoSkuUpdates: Array<{
    id: number;
    version: number;
    skuCode: string;
    skuCodeNorm: string;
  }> = [];

  if (codeOrPatternChanged) {
    const childSkus = await listStockSkus(db, id);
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
        version: sku.version,
        skuCode: resolved.skuCode,
        skuCodeNorm: resolved.skuCodeNorm,
      };
    });

    const autoChildIds = new Set(plannedAutoSkuUpdates.map((item) => item.id));
    const seenNorms = new Set<string>();
    for (const item of plannedAutoSkuUpdates) {
      if (seenNorms.has(item.skuCodeNorm)) {
        throw new ApiError({
          status: 409,
          code: 'DUPLICATE_SKU',
          message: `Cannot update product because SKU code "${item.skuCode}" would duplicate another SKU in the same product.`,
        });
      }
      seenNorms.add(item.skuCodeNorm);
      await assertSkuCodeAvailable(
        db,
        item.skuCodeNorm,
        item.skuCode,
        autoChildIds,
      );
    }
  }

  const sets: string[] = [];
  const params: unknown[] = [];

  if (patch.product_code !== undefined) {
    sets.push('product_code = ?');
    params.push(nextProductCode);
  }
  if (patch.pattern !== undefined) {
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

  sets.push('version = version + 1');
  sets.push('updated_by = ?');
  params.push(actorId);
  sets.push("updated_at = datetime('now')");
  params.push(id, patch.version);

  const nextVersion = patch.version + 1;
  const statements: D1PreparedStatement[] = [];

  if (patch.pattern !== undefined) {
    statements.push(
      db
        .prepare(`INSERT OR IGNORE INTO patterns (name) VALUES (?)`)
        .bind(nextPattern),
    );
  }

  const productUpdateIndex = statements.length;
  statements.push(
    db
      .prepare(
        `UPDATE products
         SET ${sets.join(', ')}
         WHERE id = ? AND version = ?`,
      )
      .bind(...params),
  );

  for (const item of plannedAutoSkuUpdates) {
    statements.push(
      db
        .prepare(
          `UPDATE stock_skus
           SET sku_code = ?,
               sku_code_norm = ?,
               version = version + 1,
               updated_by = ?,
               updated_at = datetime('now')
           WHERE id = ?
             AND version = ?
             AND EXISTS (
               SELECT 1 FROM products
               WHERE id = ? AND product_code = ? AND pattern = ? AND version = ?
             )`,
        )
        .bind(
          item.skuCode,
          item.skuCodeNorm,
          actorId,
          item.id,
          item.version,
          id,
          nextProductCode,
          nextPattern,
          nextVersion,
        ),
    );
  }

  if (shouldBackfillUnitCost) {
    statements.push(
      db
        .prepare(
          `UPDATE sale_lines
           SET unit_cost_snapshot = ?,
               updated_at = datetime('now')
           WHERE product_id = ?
             AND unit_cost_snapshot IS NULL
             AND EXISTS (
               SELECT 1 FROM products
               WHERE id = ? AND unit_cost = ? AND version = ?
             )`,
        )
        .bind(patch.unit_cost, id, id, patch.unit_cost, nextVersion),
    );
  }

  let batchResults: D1Result[];
  try {
    batchResults = await db.batch(statements);
  } catch (err) {
    if (isSqliteUniqueError(err)) {
      const msg = getErrorText(err);
      if (msg.includes('stock_skus')) {
        throw new ApiError({
          status: 409,
          code: 'DUPLICATE_SKU',
          message: 'Updated SKU code conflicts with an existing Stock SKU.',
        });
      }
      throw new ApiError({
        status: 409,
        code: 'CONFLICT',
        message: `Product "${nextProductCode}" with pattern "${nextPattern}" already exists.`,
      });
    }
    throw err;
  }

  const changes = batchResults[productUpdateIndex]?.meta.changes ?? 0;
  if (changes === 0) {
    const latest = await getProductById(db, id);
    if (!latest) {
      throw new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: `Product ${id} not found.`,
      });
    }
    const updatedByName = await getUserDisplayName(
      db,
      latest.updated_by ?? latest.created_by,
    );
    throw new VersionConflictError({ latest, updatedByName });
  }

  const updated = await getProductById(db, id);
  if (!updated) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Product ${id} not found.`,
    });
  }
  return updated;
}

export async function deleteProduct(db: D1Database, id: number): Promise<void> {
  let result: D1Result;
  try {
    result = await db
      .prepare(`DELETE FROM products WHERE id = ?`)
      .bind(id)
      .run();
  } catch (err) {
    if (isSqliteForeignKeyError(err)) {
      throw new ApiError({
        status: 409,
        code: 'IN_USE',
        message:
          'Product cannot be deleted because it still has Stock SKUs or related records.',
      });
    }
    throw err;
  }

  if ((result.meta.changes ?? 0) === 0) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Product ${id} not found.`,
    });
  }
}

export async function listStockSkus(
  db: D1Database,
  productId?: number,
): Promise<StockSkuRow[]> {
  if (productId !== undefined) {
    const { results } = await db
      .prepare(
        `SELECT ${STOCK_SKU_COLUMNS}
         FROM stock_skus
         WHERE product_id = ?
         ORDER BY id ASC`,
      )
      .bind(productId)
      .all();
    return parseRows(results, StockSkuRowSchema);
  }

  const { results } = await db
    .prepare(
      `SELECT ${STOCK_SKU_COLUMNS}
       FROM stock_skus
       ORDER BY product_id ASC, id ASC`,
    )
    .all();
  return parseRows(results, StockSkuRowSchema);
}

export async function listStockSkusWithProduct(
  db: D1Database,
  productId?: number,
): Promise<StockSkuWithProduct[]> {
  const baseSelect = `
    SELECT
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
      ss.version,
      ss.created_by,
      ss.updated_by,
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
  `;

  if (productId !== undefined) {
    const { results } = await db
      .prepare(
        `${baseSelect}
         WHERE ss.product_id = ?
         ORDER BY p.product_code ASC, p.pattern ASC, ss.color ASC`,
      )
      .bind(productId)
      .all();
    return parseRows(results, StockSkuWithProductSchema);
  }

  const { results } = await db
    .prepare(
      `${baseSelect}
       ORDER BY p.product_code ASC, p.pattern ASC, ss.color ASC`,
    )
    .all();
  return parseRows(results, StockSkuWithProductSchema);
}

export async function getStockSkuById(
  db: D1Database,
  id: number,
): Promise<StockSkuRow | null> {
  const row = await db
    .prepare(`SELECT ${STOCK_SKU_COLUMNS} FROM stock_skus WHERE id = ?`)
    .bind(id)
    .first();
  return parseRow(row, StockSkuRowSchema);
}

export async function createStockSku(
  db: D1Database,
  input: CreateStockSkuInput,
  actorId: number,
): Promise<StockSkuRow> {
  const product = await getProductById(db, input.product_id);
  if (!product) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Product ${input.product_id} not found.`,
    });
  }

  const color = normalizeLabel(input.color, 'color');
  const imageRelPath = input.image_rel_path ?? null;
  const lowStockThreshold = input.low_stock_threshold ?? 5;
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

  await assertSkuCodeAvailable(db, skuCodeNorm, skuCode, new Set());

  let batchResults: D1Result[];
  try {
    batchResults = await db.batch([
      db
        .prepare(`INSERT OR IGNORE INTO colors (name) VALUES (?)`)
        .bind(color),
      db
        .prepare(
          `INSERT INTO stock_skus (
             product_id, color, sku_code, sku_code_norm, is_custom_sku,
             image_rel_path, low_stock_threshold, status, note,
             created_by, updated_by
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          input.product_id,
          color,
          skuCode,
          skuCodeNorm,
          isCustomFlag,
          imageRelPath,
          lowStockThreshold,
          status,
          note,
          actorId,
          actorId,
        ),
    ]);
  } catch (err) {
    if (isSqliteUniqueError(err)) {
      throw new ApiError({
        status: 409,
        code: 'DUPLICATE_SKU',
        message: `Stock SKU "${skuCode}" or color "${color}" already exists.`,
      });
    }
    throw err;
  }

  const createdId = batchResults[1]?.meta.last_row_id;
  if (typeof createdId !== 'number' || createdId <= 0) {
    throw new ApiError({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Failed to load created Stock SKU.',
    });
  }

  const created = await getStockSkuById(db, createdId);
  if (!created) {
    throw new ApiError({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Failed to load created Stock SKU.',
    });
  }
  return created;
}

export async function updateStockSku(
  db: D1Database,
  id: number,
  patch: UpdateStockSkuInput,
  actorId: number,
): Promise<StockSkuRow> {
  const existing = await getStockSkuById(db, id);
  if (!existing) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Stock SKU ${id} not found.`,
    });
  }

  if (existing.version !== patch.version) {
    const updatedByName = await getUserDisplayName(
      db,
      existing.updated_by ?? existing.created_by,
    );
    throw new VersionConflictError({ latest: existing, updatedByName });
  }

  const sets: string[] = [];
  const params: unknown[] = [];

  const nextColor =
    patch.color !== undefined
      ? normalizeLabel(patch.color, 'color')
      : existing.color;
  const nextIsCustom =
    patch.is_custom_sku !== undefined
      ? patch.is_custom_sku
      : existing.is_custom_sku === 1;

  if (patch.color !== undefined) {
    sets.push('color = ?');
    params.push(nextColor);
  }

  const shouldRecomputeSku =
    patch.color !== undefined ||
    patch.is_custom_sku !== undefined ||
    patch.sku_code !== undefined;

  if (shouldRecomputeSku) {
    const product = await getProductById(db, existing.product_id);
    if (!product) {
      throw new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: `Product ${existing.product_id} not found.`,
      });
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

    await assertSkuCodeAvailable(db, skuCodeNorm, skuCode, new Set([id]));

    sets.push('sku_code = ?', 'sku_code_norm = ?', 'is_custom_sku = ?');
    params.push(skuCode, skuCodeNorm, isCustomFlag);
  }

  if (patch.image_rel_path !== undefined) {
    sets.push('image_rel_path = ?');
    params.push(patch.image_rel_path);
  }
  if (patch.low_stock_threshold !== undefined) {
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

  sets.push('version = version + 1');
  sets.push('updated_by = ?');
  params.push(actorId);
  sets.push("updated_at = datetime('now')");
  params.push(id, patch.version);

  const statements: D1PreparedStatement[] = [];
  if (patch.color !== undefined) {
    statements.push(
      db
        .prepare(`INSERT OR IGNORE INTO colors (name) VALUES (?)`)
        .bind(nextColor),
    );
  }

  const skuUpdateIndex = statements.length;
  statements.push(
    db
      .prepare(
        `UPDATE stock_skus
         SET ${sets.join(', ')}
         WHERE id = ? AND version = ?`,
      )
      .bind(...params),
  );

  let batchResults: D1Result[];
  try {
    batchResults = await db.batch(statements);
  } catch (err) {
    if (isSqliteUniqueError(err)) {
      throw new ApiError({
        status: 409,
        code: 'DUPLICATE_SKU',
        message: 'Updated Stock SKU code or color conflicts with an existing SKU.',
      });
    }
    throw err;
  }

  const changes = batchResults[skuUpdateIndex]?.meta.changes ?? 0;
  if (changes === 0) {
    const latest = await getStockSkuById(db, id);
    if (!latest) {
      throw new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: `Stock SKU ${id} not found.`,
      });
    }
    const updatedByName = await getUserDisplayName(
      db,
      latest.updated_by ?? latest.created_by,
    );
    throw new VersionConflictError({ latest, updatedByName });
  }

  const updated = await getStockSkuById(db, id);
  if (!updated) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Stock SKU ${id} not found.`,
    });
  }
  return updated;
}

export async function updateStockSkuImage(
  db: D1Database,
  id: number,
  imageRelPath: string | null,
  expectedVersion: number,
  actorId: number,
): Promise<{ sku: StockSkuRow; previousImageRelPath: string | null }> {
  const existing = await getStockSkuById(db, id);
  if (!existing) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Stock SKU ${id} not found.`,
    });
  }

  if (existing.version !== expectedVersion) {
    const updatedByName = await getUserDisplayName(
      db,
      existing.updated_by ?? existing.created_by,
    );
    throw new VersionConflictError({ latest: existing, updatedByName });
  }

  const result = await db
    .prepare(
      `UPDATE stock_skus
       SET image_rel_path = ?,
           version = version + 1,
           updated_by = ?,
           updated_at = datetime('now')
       WHERE id = ? AND version = ?`,
    )
    .bind(imageRelPath, actorId, id, expectedVersion)
    .run();

  if ((result.meta.changes ?? 0) === 0) {
    const latest = await getStockSkuById(db, id);
    if (!latest) {
      throw new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: `Stock SKU ${id} not found.`,
      });
    }
    const updatedByName = await getUserDisplayName(
      db,
      latest.updated_by ?? latest.created_by,
    );
    throw new VersionConflictError({ latest, updatedByName });
  }

  const updated = await getStockSkuById(db, id);
  if (!updated) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Stock SKU ${id} not found.`,
    });
  }

  return {
    sku: updated,
    previousImageRelPath: existing.image_rel_path,
  };
}

export async function deleteStockSku(
  db: D1Database,
  id: number,
): Promise<{ deletedId: number; imageRelPath: string | null }> {
  const existing = await getStockSkuById(db, id);
  if (!existing) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Stock SKU ${id} not found.`,
    });
  }

  let result: D1Result;
  try {
    result = await db
      .prepare(`DELETE FROM stock_skus WHERE id = ?`)
      .bind(id)
      .run();
  } catch (err) {
    if (isSqliteForeignKeyError(err)) {
      throw new ApiError({
        status: 409,
        code: 'IN_USE',
        message:
          'Stock SKU cannot be deleted because it has stock movements or related records.',
      });
    }
    throw err;
  }

  if ((result.meta.changes ?? 0) === 0) {
    throw new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: `Stock SKU ${id} not found.`,
    });
  }

  return {
    deletedId: id,
    imageRelPath: existing.image_rel_path,
  };
}
