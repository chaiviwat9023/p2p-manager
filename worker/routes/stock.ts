import { Hono } from 'hono';
import { z } from 'zod';
import {
  badRequest,
  handleApiError,
  parseJsonBody,
  parsePositiveIntParam,
  validationError,
} from '../lib/errors';
import {
  listCurrentStock,
  listStockLedger,
  MovementTypeSchema,
  normalizeOpeningBalanceDate,
  recordStockMovement,
  voidStockMovement,
} from '../repos/stockRepo';
import type { AppEnv } from '../types';

const RecordStockMovementSchema = z
  .object({
    stock_sku_id: z.number().int().positive(),
    movement_type: MovementTypeSchema,
    quantity: z.number().int().positive(),
    channel: z.string().nullable().optional(),
    occurred_at: z.string().trim().min(1, 'occurred_at is required.'),
    note: z.string().max(1000).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.movement_type === 'ขาย') {
      const ch = data.channel?.normalize('NFC').trim() ?? '';
      if (ch.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['channel'],
          message: "channel is required when movement_type is 'ขาย'.",
        });
      }
    }
    if (data.movement_type === 'ยกมา') {
      if (normalizeOpeningBalanceDate(data.occurred_at) === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['occurred_at'],
          message:
            "occurred_at for Opening Balance ('ยกมา') must start with a valid YYYY-MM-DD date.",
        });
      }
    }
  });

const VoidStockMovementSchema = z.object({
  void_reason: z.string().max(500).optional().default(''),
});

export const stockRoutes = new Hono<AppEnv>();

stockRoutes.get('/current', async (c) => {
  try {
    const items = await listCurrentStock(c.env.DB);
    return c.json({ items });
  } catch (err) {
    return handleApiError(c, err);
  }
});

stockRoutes.get('/movements', async (c) => {
  const rawSkuId = c.req.query('skuId');
  let skuId: number | undefined;
  if (rawSkuId !== undefined && rawSkuId.trim().length > 0) {
    const parsedSkuId = parsePositiveIntParam(rawSkuId.trim());
    if (parsedSkuId === null) {
      return validationError(c, 'Query parameter skuId must be a positive integer.');
    }
    skuId = parsedSkuId;
  }

  const rawLimit = c.req.query('limit');
  let limit: number | undefined;
  if (rawLimit !== undefined && rawLimit.trim().length > 0) {
    const parsedLimit = parsePositiveIntParam(rawLimit.trim());
    if (parsedLimit === null || parsedLimit > 1000) {
      return validationError(
        c,
        'Query parameter limit must be an integer between 1 and 1000.',
      );
    }
    limit = parsedLimit;
  }

  try {
    const movements = await listStockLedger(c.env.DB, { skuId, limit });
    return c.json({ movements });
  } catch (err) {
    return handleApiError(c, err);
  }
});

stockRoutes.post('/movements', async (c) => {
  const body = await parseJsonBody(c, RecordStockMovementSchema);
  if (!body.ok) {
    return body.response;
  }

  try {
    const movement = await recordStockMovement(
      c.env.DB,
      body.data,
      c.var.currentUser.id,
    );
    return c.json({ movement }, 201);
  } catch (err) {
    return handleApiError(c, err);
  }
});

stockRoutes.post('/movements/:id/void', async (c) => {
  const id = parsePositiveIntParam(c.req.param('id'));
  if (id === null) {
    return badRequest(c, 'Movement ID must be a positive integer.');
  }

  let rawBody: unknown = {};
  const rawText = await c.req.text();
  if (rawText.trim().length > 0) {
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return badRequest(c, 'Invalid JSON request body.');
    }
  }

  const parsed = VoidStockMovementSchema.safeParse(rawBody);
  if (!parsed.success) {
    return validationError(
      c,
      'Request validation failed.',
      parsed.error.flatten(),
    );
  }

  try {
    const movement = await voidStockMovement(
      c.env.DB,
      id,
      parsed.data.void_reason,
      c.var.currentUser.id,
    );
    return c.json({ movement });
  } catch (err) {
    return handleApiError(c, err);
  }
});
