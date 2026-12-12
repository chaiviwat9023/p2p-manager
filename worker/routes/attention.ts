import { Hono } from 'hono';
import { z } from 'zod';
import {
  badRequest,
  handleApiError,
  notFound,
  parseJsonBody,
  parsePositiveIntParam,
  validationError,
} from '../lib/errors';
import {
  deleteSkuAlias,
  listSkuAliases,
  upsertSkuAlias,
} from '../repos/aliasRepo';
import {
  listNeedsAttentionLines,
  quickAddProductSkuAndResolve,
  reResolveAllUnresolvedLines,
  resolveSaleLine,
} from '../repos/salesRepo';
import type { AppEnv } from '../types';

const AttentionFilterSchema = z.enum(['unmatched_sku', 'missing_cost']);

const ResolveSaleLineSchema = z
  .object({
    stock_sku_id: z.number().int().positive().optional(),
    stockSkuId: z.number().int().positive().optional(),
    version: z.number().int().positive(),
    save_sku_alias: z.boolean().optional(),
    saveSkuAlias: z.boolean().optional(),
    alias_match_type: z.enum(['seller_sku', 'product_name']).optional(),
    aliasMatchType: z.enum(['seller_sku', 'product_name']).optional(),
    channel_scope: z.string().trim().nullable().optional(),
    channelScope: z.string().trim().nullable().optional(),
    seller_sku_raw: z.string().nullable().optional(),
    sellerSkuRaw: z.string().nullable().optional(),
    product_name_raw: z.string().nullable().optional(),
    productNameRaw: z.string().nullable().optional(),
  })
  .refine(
    (data) => data.stock_sku_id !== undefined || data.stockSkuId !== undefined,
    { message: 'stock_sku_id is required.' },
  );

const QuickAddSchema = z.object({
  product_code: z.string().trim().min(1, 'product_code must not be empty.'),
  pattern: z.string().optional(),
  name: z.string().optional(),
  color: z.string().trim().min(1, 'color must not be empty.'),
  unit_cost: z.number().finite().min(0).nullable(),
  sale_price: z.number().finite().min(0).nullable().optional(),
  sku_code: z.string().optional(),
  is_custom_sku: z.boolean().optional(),
  low_stock_threshold: z.number().int().min(0).optional(),
  version: z.number().int().positive().optional(),
  save_sku_alias: z.boolean().optional(),
  saveSkuAlias: z.boolean().optional(),
  alias_match_type: z.enum(['seller_sku', 'product_name']).optional(),
  aliasMatchType: z.enum(['seller_sku', 'product_name']).optional(),
  channel_scope: z.string().trim().nullable().optional(),
  channelScope: z.string().trim().nullable().optional(),
  seller_sku_raw: z.string().nullable().optional(),
  sellerSkuRaw: z.string().nullable().optional(),
  product_name_raw: z.string().nullable().optional(),
  productNameRaw: z.string().nullable().optional(),
});

const UpsertAliasSchema = z.object({
  channel: z.string().trim().nullable().optional().default(null),
  match_type: z.enum(['seller_sku', 'product_name']),
  raw_value_norm: z.string().trim().min(1, 'raw_value_norm must not be empty.'),
  stock_sku_id: z.number().int().positive(),
});

export const attentionRoutes = new Hono<AppEnv>();

attentionRoutes.get('/', async (c) => {
  const rawFilter = c.req.query('filter');
  let filter: 'unmatched_sku' | 'missing_cost' | undefined;

  if (rawFilter !== undefined && rawFilter.length > 0) {
    const parsedFilter = AttentionFilterSchema.safeParse(rawFilter);
    if (!parsedFilter.success) {
      return validationError(
        c,
        'Invalid attention filter. Expected "unmatched_sku" or "missing_cost".',
      );
    }
    filter = parsedFilter.data;
  }

  try {
    const lines = await listNeedsAttentionLines(c.env.DB, filter);
    return c.json({ lines });
  } catch (err) {
    return handleApiError(c, err);
  }
});

attentionRoutes.post('/re-resolve', async (c) => {
  try {
    const result = await reResolveAllUnresolvedLines(c.env.DB);
    return c.json(result);
  } catch (err) {
    return handleApiError(c, err);
  }
});

attentionRoutes.post('/:saleLineId/resolve', async (c) => {
  const saleLineId = parsePositiveIntParam(c.req.param('saleLineId'));
  if (saleLineId === null) {
    return badRequest(c, 'Invalid sale line ID.');
  }

  const body = await parseJsonBody(c, ResolveSaleLineSchema);
  if (!body.ok) {
    return body.response;
  }

  const stockSkuId = body.data.stock_sku_id ?? body.data.stockSkuId;
  if (stockSkuId === undefined) {
    return validationError(c, 'stock_sku_id is required.');
  }

  try {
    const result = await resolveSaleLine(c.env.DB, {
      saleLineId,
      stockSkuId,
      version: body.data.version,
      userId: c.var.currentUser.id,
      saveSkuAlias: body.data.saveSkuAlias ?? body.data.save_sku_alias,
      aliasMatchType: body.data.aliasMatchType ?? body.data.alias_match_type,
      channelScope:
        body.data.channelScope !== undefined
          ? body.data.channelScope
          : body.data.channel_scope,
      sellerSkuRaw:
        body.data.sellerSkuRaw !== undefined
          ? body.data.sellerSkuRaw
          : body.data.seller_sku_raw,
      productNameRaw:
        body.data.productNameRaw !== undefined
          ? body.data.productNameRaw
          : body.data.product_name_raw,
    });
    return c.json(result);
  } catch (err) {
    return handleApiError(c, err);
  }
});

attentionRoutes.post('/:saleLineId/quick-add', async (c) => {
  const saleLineId = parsePositiveIntParam(c.req.param('saleLineId'));
  if (saleLineId === null) {
    return badRequest(c, 'Invalid sale line ID.');
  }

  const body = await parseJsonBody(c, QuickAddSchema);
  if (!body.ok) {
    return body.response;
  }

  try {
    const result = await quickAddProductSkuAndResolve(c.env.DB, {
      saleLineId,
      productCode: body.data.product_code,
      pattern: body.data.pattern,
      name: body.data.name,
      color: body.data.color,
      unitCost: body.data.unit_cost,
      salePrice: body.data.sale_price,
      skuCode: body.data.sku_code,
      isCustomSku: body.data.is_custom_sku,
      lowStockThreshold: body.data.low_stock_threshold,
      version: body.data.version,
      userId: c.var.currentUser.id,
      saveSkuAlias: body.data.saveSkuAlias ?? body.data.save_sku_alias,
      aliasMatchType: body.data.aliasMatchType ?? body.data.alias_match_type,
      channelScope:
        body.data.channelScope !== undefined
          ? body.data.channelScope
          : body.data.channel_scope,
      sellerSkuRaw:
        body.data.sellerSkuRaw !== undefined
          ? body.data.sellerSkuRaw
          : body.data.seller_sku_raw,
      productNameRaw:
        body.data.productNameRaw !== undefined
          ? body.data.productNameRaw
          : body.data.product_name_raw,
    });
    return c.json(result, 201);
  } catch (err) {
    return handleApiError(c, err);
  }
});

export const aliasRoutes = new Hono<AppEnv>();

aliasRoutes.get('/', async (c) => {
  try {
    const aliases = await listSkuAliases(c.env.DB);
    return c.json({ aliases });
  } catch (err) {
    return handleApiError(c, err);
  }
});

aliasRoutes.post('/', async (c) => {
  const body = await parseJsonBody(c, UpsertAliasSchema);
  if (!body.ok) {
    return body.response;
  }

  try {
    const alias = await upsertSkuAlias(c.env.DB, {
      channel: body.data.channel,
      matchType: body.data.match_type,
      rawValue: body.data.raw_value_norm,
      stockSkuId: body.data.stock_sku_id,
      createdBy: c.var.currentUser.id,
    });
    return c.json({ alias }, 201);
  } catch (err) {
    return handleApiError(c, err);
  }
});

aliasRoutes.delete('/:id', async (c) => {
  const id = parsePositiveIntParam(c.req.param('id'));
  if (id === null) {
    return badRequest(c, 'Invalid SKU alias ID.');
  }

  try {
    const deleted = await deleteSkuAlias(c.env.DB, id);
    if (!deleted) {
      return notFound(c, `SKU alias ${id} not found.`);
    }
    return c.json({ deleted: id });
  } catch (err) {
    return handleApiError(c, err);
  }
});
