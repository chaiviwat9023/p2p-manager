import { Hono } from 'hono';
import { z } from 'zod';
import { handleApiError, validationError } from '../lib/errors';
import { getDashboardSummary } from '../repos/dashboardRepo';
import type { AppEnv } from '../types';

const DashboardQuerySchema = z.object({
  startDate: z.string().trim().optional(),
  endDate: z.string().trim().optional(),
  channel: z.string().trim().optional(),
  granularity: z.enum(['day', 'week', 'month']).optional(),
});

export const dashboardRoutes = new Hono<AppEnv>();

dashboardRoutes.get('/', async (c) => {
  const parsed = DashboardQuerySchema.safeParse({
    startDate: c.req.query('startDate') || undefined,
    endDate: c.req.query('endDate') || undefined,
    channel: c.req.query('channel') || undefined,
    granularity: c.req.query('granularity') || undefined,
  });

  if (!parsed.success) {
    return validationError(
      c,
      'Invalid dashboard query parameters.',
      parsed.error.flatten(),
    );
  }

  try {
    const summary = await getDashboardSummary(c.env.DB, parsed.data);
    return c.json(summary);
  } catch (err) {
    return handleApiError(c, err);
  }
});
