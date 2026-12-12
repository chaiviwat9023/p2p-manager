import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, UserRecord } from '../types';

const UserRecordSchema = z.object({
  id: z.number().int().positive(),
  email: z.string().min(1),
  display_name: z.string().min(1),
  role: z.enum(['owner', 'staff']),
  status: z.enum(['active', 'inactive']),
  created_at: z.string(),
  updated_at: z.string(),
});

export const meRoutes = new Hono<AppEnv>();

meRoutes.get('/me', (c) => {
  return c.json({ user: c.var.currentUser });
});

meRoutes.get('/users', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, email, display_name, role, status, created_at, updated_at
     FROM users
     ORDER BY id ASC`,
  ).all();

  const users: UserRecord[] = [];
  for (const row of results) {
    const parsed = UserRecordSchema.safeParse(row);
    if (parsed.success) {
      users.push(parsed.data);
    }
  }

  return c.json({ users });
});
