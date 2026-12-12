import { Hono } from 'hono';
import { handleApiError } from '../lib/errors';
import type { AppEnv } from '../types';

export const exportRoutes = new Hono<AppEnv>();

exportRoutes.get('/json', async (c) => {
  try {
    const [
      usersRes,
      channelsRes,
      patternsRes,
      colorsRes,
      productsRes,
      stockSkusRes,
      skuAliasesRes,
      importBatchesRes,
      saleLinesRes,
      stockMovementsRes,
    ] = await c.env.DB.batch([
      c.env.DB.prepare(`SELECT * FROM users ORDER BY id ASC`),
      c.env.DB.prepare(`SELECT * FROM channels ORDER BY name ASC`),
      c.env.DB.prepare(`SELECT * FROM patterns ORDER BY created_at ASC, name ASC`),
      c.env.DB.prepare(`SELECT * FROM colors ORDER BY created_at ASC, name ASC`),
      c.env.DB.prepare(`SELECT * FROM products ORDER BY id ASC`),
      c.env.DB.prepare(`SELECT * FROM stock_skus ORDER BY id ASC`),
      c.env.DB.prepare(`SELECT * FROM sku_aliases ORDER BY id ASC`),
      c.env.DB.prepare(`SELECT * FROM import_batches ORDER BY id ASC`),
      c.env.DB.prepare(`SELECT * FROM sale_lines ORDER BY id ASC`),
      c.env.DB.prepare(`SELECT * FROM stock_movements ORDER BY id ASC`),
    ]);

    return c.json({
      schema_version: 1,
      exported_at: new Date().toISOString(),
      tables: {
        users: usersRes?.results ?? [],
        channels: channelsRes?.results ?? [],
        patterns: patternsRes?.results ?? [],
        colors: colorsRes?.results ?? [],
        products: productsRes?.results ?? [],
        stock_skus: stockSkusRes?.results ?? [],
        sku_aliases: skuAliasesRes?.results ?? [],
        import_batches: importBatchesRes?.results ?? [],
        sale_lines: saleLinesRes?.results ?? [],
        stock_movements: stockMovementsRes?.results ?? [],
      },
    });
  } catch (err) {
    return handleApiError(c, err);
  }
});
