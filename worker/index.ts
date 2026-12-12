import { Hono } from 'hono';
import { csrf } from 'hono/csrf';
import { handleApiError, notFound } from './lib/errors';
import { authMiddleware } from './middleware/auth';
import { aliasRoutes, attentionRoutes } from './routes/attention';
import { catalogRoutes } from './routes/catalog';
import { dashboardRoutes } from './routes/dashboard';
import { exportRoutes } from './routes/export';
import { imageRoutes } from './routes/images';
import { importRoutes } from './routes/imports';
import { meRoutes } from './routes/me';
import { referenceRoutes } from './routes/reference';
import { stockRoutes } from './routes/stock';
import type { AppEnv } from './types';

export const app = new Hono<AppEnv>();

app.onError((err, c) => handleApiError(c, err));

// Defense-in-depth: CSRF origin / Sec-Fetch-Site validation + Cloudflare Access auth on all /api/*
app.use('/api/*', csrf());
app.use('/api/*', authMiddleware);

app.route('/api', meRoutes);
app.route('/api/reference', referenceRoutes);
app.route('/api', catalogRoutes);
app.route('/api', imageRoutes);
app.route('/api/stock', stockRoutes);
app.route('/api/dashboard', dashboardRoutes);
app.route('/api/imports', importRoutes);
app.route('/api/attention', attentionRoutes);
app.route('/api/aliases', aliasRoutes);
app.route('/api/export', exportRoutes);

app.all('/api/*', (c) => notFound(c, 'API endpoint not found.'));

app.all('*', (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.text('Not Found', 404);
});

export default app;
