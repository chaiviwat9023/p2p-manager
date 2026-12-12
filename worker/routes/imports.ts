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
  MAX_IMPORT_LINES,
  commitImport,
  deleteImportBatch,
  getImportBatchById,
  listImportBatches,
  listSaleLinesByBatch,
  previewImport,
  updateImportBatchAffectsStock,
} from '../repos/salesRepo';
import type { AppEnv } from '../types';

const RawSaleLineSchema = z.object({
  channel: z.enum(['Shopee', 'TikTok']),
  order_id: z.string().trim().min(1),
  line_key: z.string().trim().min(1),
  external_line_id: z.string().nullable().optional().default(null),
  order_date: z.string().nullable().optional().default(null),
  order_status_raw: z.string(),
  seller_sku_raw: z.string().nullable().optional().default(null),
  product_name_raw: z.string(),
  variation_raw: z.string().nullable().optional().default(null),
  quantity: z.number().int().min(0),
  returned_qty: z.number().int().min(0).optional().default(0),
});

const ImportPayloadSchema = z.object({
  channel: z.enum(['Shopee', 'TikTok']),
  period_label: z.string().trim().min(1).optional(),
  periodLabel: z.string().trim().min(1).optional(),
  filename: z.string().trim().nullable().optional(),
  affects_stock: z.boolean().optional(),
  affectsStock: z.boolean().optional(),
  source_type: z.enum(['xlsx_upload', 'api_sync']).optional(),
  lines: z
    .array(RawSaleLineSchema)
    .max(
      MAX_IMPORT_LINES,
      `Import batch exceeds the maximum limit of ${MAX_IMPORT_LINES} lines.`,
    ),
});

const PatchImportBatchSchema = z.object({
  affects_stock: z.boolean(),
});

export const importRoutes = new Hono<AppEnv>();

importRoutes.post('/preview', async (c) => {
  const body = await parseJsonBody(c, ImportPayloadSchema);
  if (!body.ok) {
    return body.response;
  }

  const periodLabel = body.data.periodLabel ?? body.data.period_label ?? '';
  const affectsStock = body.data.affectsStock ?? body.data.affects_stock ?? true;
  const filename = body.data.filename ?? null;

  try {
    const report = await previewImport(c.env.DB, {
      channel: body.data.channel,
      periodLabel,
      filename,
      affectsStock,
      lines: body.data.lines,
    });
    return c.json(report);
  } catch (err) {
    return handleApiError(c, err);
  }
});

importRoutes.post('/', async (c) => {
  const body = await parseJsonBody(c, ImportPayloadSchema);
  if (!body.ok) {
    return body.response;
  }

  const periodLabel = body.data.periodLabel ?? body.data.period_label;
  if (!periodLabel) {
    return validationError(c, 'period_label is required.');
  }

  const affectsStock = body.data.affectsStock ?? body.data.affects_stock ?? true;
  const filename = body.data.filename ?? null;

  try {
    const result = await commitImport(c.env.DB, {
      channel: body.data.channel,
      periodLabel,
      filename,
      affectsStock,
      sourceType: body.data.source_type,
      lines: body.data.lines,
      userId: c.var.currentUser.id,
    });
    return c.json(result, 201);
  } catch (err) {
    return handleApiError(c, err);
  }
});

importRoutes.get('/batches', async (c) => {
  try {
    const batches = await listImportBatches(c.env.DB);
    return c.json({ batches });
  } catch (err) {
    return handleApiError(c, err);
  }
});

importRoutes.get('/batches/:id/lines', async (c) => {
  const batchId = parsePositiveIntParam(c.req.param('id'));
  if (batchId === null) {
    return badRequest(c, 'Invalid import batch ID.');
  }

  try {
    const batch = await getImportBatchById(c.env.DB, batchId);
    if (!batch) {
      return notFound(c, `Import batch ${batchId} not found.`);
    }
    const lines = await listSaleLinesByBatch(c.env.DB, batchId);
    return c.json({ lines });
  } catch (err) {
    return handleApiError(c, err);
  }
});

importRoutes.patch('/batches/:id', async (c) => {
  const batchId = parsePositiveIntParam(c.req.param('id'));
  if (batchId === null) {
    return badRequest(c, 'Invalid import batch ID.');
  }

  const body = await parseJsonBody(c, PatchImportBatchSchema);
  if (!body.ok) {
    return body.response;
  }

  try {
    const batch = await updateImportBatchAffectsStock(
      c.env.DB,
      batchId,
      body.data.affects_stock,
    );
    if (!batch) {
      return notFound(c, `Import batch ${batchId} not found.`);
    }
    return c.json({ batch });
  } catch (err) {
    return handleApiError(c, err);
  }
});

importRoutes.delete('/batches/:id', async (c) => {
  const batchId = parsePositiveIntParam(c.req.param('id'));
  if (batchId === null) {
    return badRequest(c, 'Invalid import batch ID.');
  }

  try {
    const deleted = await deleteImportBatch(c.env.DB, batchId);
    if (!deleted) {
      return notFound(c, `Import batch ${batchId} not found.`);
    }
    return c.json({ deleted: batchId });
  } catch (err) {
    return handleApiError(c, err);
  }
});
