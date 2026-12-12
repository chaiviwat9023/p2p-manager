import { Hono } from 'hono';
import { z } from 'zod';
import {
  badRequest,
  handleApiError,
  parseJsonBody,
  parsePositiveIntParam,
} from '../lib/errors';
import {
  createProduct,
  createProductWithSkus,
  createStockSku,
  deleteProduct,
  deleteStockSku,
  listProducts,
  listStockSkusWithProduct,
  updateProduct,
  updateStockSku,
} from '../repos/catalogRepo';
import type { AppEnv } from '../types';

const ProductStatusSchema = z.enum(['active', 'inactive']);

const CreateProductSchema = z.object({
  product_code: z.string().trim().min(1, 'product_code must not be empty.'),
  pattern: z.string().optional(),
  name: z.string().optional(),
  unit_cost: z.number().finite().min(0).nullable().optional(),
  sale_price: z.number().finite().min(0).nullable().optional(),
  status: ProductStatusSchema.optional(),
  note: z.string().optional(),
});

const CreateProductWithSkusSchema = z.object({
  product: CreateProductSchema,
  colors: z
    .array(z.string().trim().min(1, 'Color must not be empty.'))
    .min(1, 'At least one color is required.'),
  low_stock_threshold: z.number().int().min(0).optional(),
});

const UpdateProductSchema = z.object({
  version: z.number().int().positive('version must be a positive integer.'),
  product_code: z.string().trim().min(1).optional(),
  pattern: z.string().optional(),
  name: z.string().optional(),
  unit_cost: z.number().finite().min(0).nullable().optional(),
  sale_price: z.number().finite().min(0).nullable().optional(),
  status: ProductStatusSchema.optional(),
  note: z.string().optional(),
});

const CreateStockSkuSchema = z.object({
  product_id: z.number().int().positive(),
  color: z.string().trim().min(1, 'color must not be empty.'),
  sku_code: z.string().optional(),
  is_custom_sku: z.boolean().optional(),
  image_rel_path: z.string().nullable().optional(),
  low_stock_threshold: z.number().int().min(0).optional(),
  status: ProductStatusSchema.optional(),
  note: z.string().optional(),
});

const UpdateStockSkuSchema = z.object({
  version: z.number().int().positive('version must be a positive integer.'),
  color: z.string().trim().min(1).optional(),
  sku_code: z.string().optional(),
  is_custom_sku: z.boolean().optional(),
  image_rel_path: z.string().nullable().optional(),
  low_stock_threshold: z.number().int().min(0).optional(),
  status: ProductStatusSchema.optional(),
  note: z.string().optional(),
});

export const catalogRoutes = new Hono<AppEnv>();

// --- Products ---

catalogRoutes.get('/products', async (c) => {
  try {
    const includeInactiveParam = c.req.query('includeInactive');
    const includeInactive =
      includeInactiveParam !== 'false' && includeInactiveParam !== '0';
    const products = await listProducts(c.env.DB, includeInactive);
    return c.json({ products });
  } catch (err) {
    return handleApiError(c, err);
  }
});

catalogRoutes.post('/products', async (c) => {
  const body = await parseJsonBody(c, CreateProductSchema);
  if (!body.ok) {
    return body.response;
  }

  try {
    const product = await createProduct(
      c.env.DB,
      body.data,
      c.var.currentUser.id,
    );
    return c.json({ product }, 201);
  } catch (err) {
    return handleApiError(c, err);
  }
});

catalogRoutes.post('/products/with-skus', async (c) => {
  const body = await parseJsonBody(c, CreateProductWithSkusSchema);
  if (!body.ok) {
    return body.response;
  }

  try {
    const result = await createProductWithSkus(
      c.env.DB,
      body.data,
      c.var.currentUser.id,
    );
    return c.json(result, 201);
  } catch (err) {
    return handleApiError(c, err);
  }
});

catalogRoutes.patch('/products/:id', async (c) => {
  const id = parsePositiveIntParam(c.req.param('id'));
  if (id === null) {
    return badRequest(c, 'Invalid product ID.');
  }

  const body = await parseJsonBody(c, UpdateProductSchema);
  if (!body.ok) {
    return body.response;
  }

  try {
    const product = await updateProduct(
      c.env.DB,
      id,
      body.data,
      c.var.currentUser.id,
    );
    return c.json({ product });
  } catch (err) {
    return handleApiError(c, err);
  }
});

catalogRoutes.delete('/products/:id', async (c) => {
  const id = parsePositiveIntParam(c.req.param('id'));
  if (id === null) {
    return badRequest(c, 'Invalid product ID.');
  }

  try {
    await deleteProduct(c.env.DB, id);
    return c.json({ deleted: id });
  } catch (err) {
    return handleApiError(c, err);
  }
});

// --- Stock SKUs ---

catalogRoutes.get('/stock-skus', async (c) => {
  const productIdRaw = c.req.query('productId');
  let productId: number | undefined;
  if (productIdRaw !== undefined) {
    const parsed = parsePositiveIntParam(productIdRaw);
    if (parsed === null) {
      return badRequest(c, 'Invalid productId query parameter.');
    }
    productId = parsed;
  }

  try {
    const skus = await listStockSkusWithProduct(c.env.DB, productId);
    return c.json({ skus });
  } catch (err) {
    return handleApiError(c, err);
  }
});

catalogRoutes.post('/stock-skus', async (c) => {
  const body = await parseJsonBody(c, CreateStockSkuSchema);
  if (!body.ok) {
    return body.response;
  }

  try {
    const sku = await createStockSku(
      c.env.DB,
      body.data,
      c.var.currentUser.id,
    );
    return c.json({ sku }, 201);
  } catch (err) {
    return handleApiError(c, err);
  }
});

catalogRoutes.patch('/stock-skus/:id', async (c) => {
  const id = parsePositiveIntParam(c.req.param('id'));
  if (id === null) {
    return badRequest(c, 'Invalid Stock SKU ID.');
  }

  const body = await parseJsonBody(c, UpdateStockSkuSchema);
  if (!body.ok) {
    return body.response;
  }

  try {
    const sku = await updateStockSku(
      c.env.DB,
      id,
      body.data,
      c.var.currentUser.id,
    );
    return c.json({ sku });
  } catch (err) {
    return handleApiError(c, err);
  }
});

catalogRoutes.delete('/stock-skus/:id', async (c) => {
  const id = parsePositiveIntParam(c.req.param('id'));
  if (id === null) {
    return badRequest(c, 'Invalid Stock SKU ID.');
  }

  try {
    const { deletedId, imageRelPath } = await deleteStockSku(c.env.DB, id);
    if (imageRelPath) {
      await c.env.R2.delete(imageRelPath);
    }
    return c.json({ deleted: deletedId });
  } catch (err) {
    return handleApiError(c, err);
  }
});
