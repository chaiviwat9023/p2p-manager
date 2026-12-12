import {
  applyD1Migrations,
  createExecutionContext,
  env,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../index';
import { clearJwksCache } from '../middleware/auth';
import type { Env } from '../types';

interface TestEnv extends Env {
  TEST_MIGRATIONS: Array<{ name: string; queries: string[] }>;
}

const testBindings = env as unknown as TestEnv;

const TEST_TEAM_DOMAIN = 'https://test-team.cloudflareaccess.com';
const TEST_AUD = 'test-access-aud-123';
const BASE_ORIGIN = 'http://localhost';

function makeLocalEnv(email = 'owner@example.com'): Env {
  return {
    DB: testBindings.DB,
    R2: testBindings.R2,
    ASSETS: testBindings.ASSETS,
    CF_ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    CF_ACCESS_AUD: TEST_AUD,
    ENVIRONMENT: 'local',
    DEV_AUTH_BYPASS_EMAIL: email,
  };
}

function makeProdEnv(): Env {
  return {
    DB: testBindings.DB,
    R2: testBindings.R2,
    ASSETS: testBindings.ASSETS,
    CF_ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    CF_ACCESS_AUD: TEST_AUD,
    ENVIRONMENT: 'production',
  };
}

async function apiRequest(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    workerEnv?: Env;
    baseUrl?: string;
    rawBody?: BodyInit;
  } = {},
): Promise<{ response: Response; ctx: ExecutionContext }> {
  const method = options.method ?? 'GET';
  const baseUrl = options.baseUrl ?? BASE_ORIGIN;
  const headers = new Headers(options.headers);

  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    if (!headers.has('Origin')) {
      headers.set('Origin', new URL(baseUrl).origin);
    }
  }

  let body: BodyInit | undefined = options.rawBody;
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(options.body);
  }

  const req = new Request(`${baseUrl}${path}`, {
    method,
    headers,
    body,
  });
  const ctx = createExecutionContext();
  const response = await app.fetch(req, options.workerEnv ?? makeLocalEnv(), ctx);
  await waitOnExecutionContext(ctx);
  return { response, ctx };
}

function makeValidWebpBytes(): Uint8Array {
  // Minimal RIFF....WEBP header (16 bytes)
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x08, 0x00, 0x00, 0x00, // size
    0x57, 0x45, 0x42, 0x50, // WEBP
    0x56, 0x50, 0x38, 0x20, // VP8
  ]);
}

function makeValidJpegBytes(): Uint8Array {
  // Minimal JPEG SOI + APP0 marker
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
}

async function resetData(): Promise<void> {
  await testBindings.DB.batch([
    testBindings.DB.prepare('DELETE FROM stock_movements'),
    testBindings.DB.prepare('DELETE FROM sale_lines'),
    testBindings.DB.prepare('DELETE FROM import_batches'),
    testBindings.DB.prepare('DELETE FROM sku_aliases'),
    testBindings.DB.prepare('DELETE FROM stock_skus'),
    testBindings.DB.prepare('DELETE FROM products'),
    testBindings.DB.prepare('DELETE FROM users'),
  ]);

  await testBindings.DB.prepare(
    `INSERT INTO users (id, email, display_name, role, status) VALUES
      (1, 'owner@example.com', 'Owner Alice', 'owner', 'active'),
      (2, 'staff@example.com', 'Staff Bob', 'staff', 'active'),
      (3, 'inactive@example.com', 'Former Charlie', 'staff', 'inactive')`,
  ).run();
}

beforeAll(async () => {
  await applyD1Migrations(testBindings.DB, testBindings.TEST_MIGRATIONS);
});

beforeEach(async () => {
  clearJwksCache();
  await resetData();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('1. Auth, RS256 JWKS, CSRF & Local Bypass', () => {
  it('returns 401 when Cloudflare Access JWT is missing in production', async () => {
    const { response } = await apiRequest('/api/me', {
      workerEnv: makeProdEnv(),
    });
    expect(response.status).toBe(401);
  });

  it('verifies RS256 JWKS token and returns active user, rejecting inactive/unknown users with 403', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = await exportJWK(publicKey);
    jwk.kid = 'test-key-1';
    jwk.alg = 'RS256';
    jwk.use = 'sig';

    const originalFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === `${TEST_TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [jwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(input, init);
    });

    const signToken = (email: string, aud = TEST_AUD, exp = '5m') =>
      new SignJWT({ email })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
        .setIssuer(TEST_TEAM_DOMAIN)
        .setAudience(aud)
        .setIssuedAt()
        .setExpirationTime(exp)
        .sign(privateKey);

    // Valid active user
    const ownerJwt = await signToken('Owner@Example.com');
    const okRes = await apiRequest('/api/me', {
      workerEnv: makeProdEnv(),
      headers: { 'Cf-Access-Jwt-Assertion': ownerJwt },
    });
    expect(okRes.response.status).toBe(200);
    const okData = (await okRes.response.json()) as { user: { id: number; email: string } };
    expect(okData.user.id).toBe(1);
    expect(okData.user.email).toBe('owner@example.com');

    // Wrong audience -> 401
    const wrongAudJwt = await signToken('owner@example.com', 'wrong-aud');
    const badAudRes = await apiRequest('/api/me', {
      workerEnv: makeProdEnv(),
      headers: { 'Cf-Access-Jwt-Assertion': wrongAudJwt },
    });
    expect(badAudRes.response.status).toBe(401);

    // Inactive D1 user -> 403
    const inactiveJwt = await signToken('inactive@example.com');
    const inactiveRes = await apiRequest('/api/me', {
      workerEnv: makeProdEnv(),
      headers: { 'Cf-Access-Jwt-Assertion': inactiveJwt },
    });
    expect(inactiveRes.response.status).toBe(403);

    // Unknown D1 user -> 403
    const unknownJwt = await signToken('stranger@example.com');
    const unknownRes = await apiRequest('/api/me', {
      workerEnv: makeProdEnv(),
      headers: { 'Cf-Access-Jwt-Assertion': unknownJwt },
    });
    expect(unknownRes.response.status).toBe(403);
  });

  it('enforces Hono CSRF Origin validation on mutating requests', async () => {
    const form = new FormData();
    form.append('name', 'ม่วง');
    const { response } = await apiRequest('/api/reference/colors', {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com' },
      rawBody: form,
    });
    expect(response.status).toBe(403);
  });

  it('permits local dev bypass ONLY on loopback hostnames', async () => {
    const loopback = await apiRequest('/api/me', {
      workerEnv: makeLocalEnv('staff@example.com'),
      baseUrl: 'http://127.0.0.1:8787',
    });
    expect(loopback.response.status).toBe(200);

    const nonLoopback = await apiRequest('/api/me', {
      workerEnv: makeLocalEnv('staff@example.com'),
      baseUrl: 'https://p2p.example.com',
    });
    expect(nonLoopback.response.status).toBe(401);
  });
});

describe('2. Quick Multi-Color Add Atomicity & Rollback', () => {
  it('creates product + multiple SKUs atomically and rolls back all on DUPLICATE_SKU', async () => {
    const { response } = await apiRequest('/api/products/with-skus', {
      method: 'POST',
      body: {
        product: {
          product_code: '3941',
          pattern: 'ช้าง',
          name: 'Elephant Pants',
          unit_cost: 95,
          sale_price: 199,
        },
        colors: ['ขาว', 'ดำ', 'แดง'],
      },
    });
    expect(response.status).toBe(201);
    const created = (await response.json()) as {
      product: { id: number; created_by: number };
      skus: Array<{ id: number; sku_code: string; created_by: number }>;
    };
    expect(created.product.created_by).toBe(1);
    expect(created.skus).toHaveLength(3);
    expect(created.skus.map((s) => s.sku_code)).toEqual([
      '3941-ช้าง-ขาว',
      '3941-ช้าง-ดำ',
      '3941-ช้าง-แดง',
    ]);

    // Create a custom SKU on product 1 that collides with a future product's generated SKU
    await apiRequest('/api/stock-skus', {
      method: 'POST',
      body: {
        product_id: created.product.id,
        color: 'เขียว',
        is_custom_sku: true,
        sku_code: '4000-ดอก-ดำ',
      },
    });

    // Attempt Quick Multi-Color Add where 2nd color collides -> entire batch must roll back
    const collisionRes = await apiRequest('/api/products/with-skus', {
      method: 'POST',
      body: {
        product: {
          product_code: '4000',
          pattern: 'ดอก',
          name: 'Floral Shirt',
        },
        colors: ['ขาว', 'ดำ', 'ฟ้า'],
      },
    });
    expect(collisionRes.response.status).toBe(409);
    const errBody = (await collisionRes.response.json()) as { code: string };
    expect(errBody.code).toBe('DUPLICATE_SKU');

    // Verify product 4000 was NOT persisted
    const listRes = await apiRequest('/api/products');
    const listData = (await listRes.response.json()) as {
      products: Array<{ product_code: string }>;
    };
    expect(listData.products.some((p) => p.product_code === '4000')).toBe(false);
  });
});

describe('3. Optimistic Locking, Child SKU Cascade & Cost Snapshot Backfill', () => {
  it('returns 409 VERSION_CONFLICT with latest + updatedByName, cascades SKU codes, and backfills NULL unit_cost_snapshot', async () => {
    const createRes = await apiRequest('/api/products/with-skus', {
      method: 'POST',
      body: {
        product: {
          product_code: '5001',
          pattern: 'ริ้ว',
          name: 'Striped Tee',
          unit_cost: null,
          sale_price: 250,
        },
        colors: ['ขาว', 'ดำ'],
      },
    });
    const { product, skus } = (await createRes.response.json()) as {
      product: { id: number; version: number };
      skus: Array<{ id: number; version: number; sku_code: string }>;
    };

    // Import one matched sale line while product.unit_cost is NULL
    await apiRequest('/api/imports', {
      method: 'POST',
      body: {
        channel: 'Shopee',
        period_label: '2026-12',
        filename: 'dec.xlsx',
        affects_stock: true,
        lines: [
          {
            channel: 'Shopee',
            order_id: 'ORD-COST-1',
            line_key: '5001-ริ้ว-ขาว#1',
            order_date: '2026-12-05T10:00:00.000Z',
            order_status_raw: 'สำเร็จแล้ว',
            seller_sku_raw: '5001-ริ้ว-ขาว',
            product_name_raw: 'Striped Tee',
            variation_raw: 'ขาว',
            quantity: 2,
            returned_qty: 0,
          },
        ],
      },
    });

    // Owner updates product_code + unit_cost (version 1 -> 2)
    const patchOk = await apiRequest(`/api/products/${product.id}`, {
      method: 'PATCH',
      workerEnv: makeLocalEnv('owner@example.com'),
      body: {
        version: 1,
        product_code: '5002',
        unit_cost: 120,
      },
    });
    expect(patchOk.response.status).toBe(200);
    const updatedProduct = (await patchOk.response.json()) as {
      product: { product_code: string; unit_cost: number; version: number };
    };
    expect(updatedProduct.product.product_code).toBe('5002');
    expect(updatedProduct.product.unit_cost).toBe(120);
    expect(updatedProduct.product.version).toBe(2);

    // Staff submits stale version 1 -> 409 VERSION_CONFLICT with Owner Alice's display_name
    const stalePatch = await apiRequest(`/api/products/${product.id}`, {
      method: 'PATCH',
      workerEnv: makeLocalEnv('staff@example.com'),
      body: {
        version: 1,
        sale_price: 299,
      },
    });
    expect(stalePatch.response.status).toBe(409);
    const conflictBody = (await stalePatch.response.json()) as {
      code: string;
      updatedByName: string;
      latest: { version: number; product_code: string };
    };
    expect(conflictBody.code).toBe('VERSION_CONFLICT');
    expect(conflictBody.updatedByName).toBe('Owner Alice');
    expect(conflictBody.latest.version).toBe(2);
    expect(conflictBody.latest.product_code).toBe('5002');

    // Verify child SKUs were cascaded & version-bumped
    const skusRes = await apiRequest(`/api/stock-skus?productId=${product.id}`);
    const skusData = (await skusRes.response.json()) as {
      skus: Array<{ id: number; sku_code: string; version: number }>;
    };
    expect(skusData.skus.map((s) => s.sku_code).sort()).toEqual([
      '5002-ริ้ว-ขาว',
      '5002-ริ้ว-ดำ',
    ]);
    for (const s of skusData.skus) {
      expect(s.version).toBe(2);
    }

    // Verify NULL unit_cost_snapshot was backfilled to 120 on sale_lines
    const lineRow = await testBindings.DB.prepare(
      `SELECT unit_cost_snapshot FROM sale_lines WHERE order_id = 'ORD-COST-1'`,
    ).first<{ unit_cost_snapshot: number | null }>();
    expect(lineRow?.unit_cost_snapshot).toBe(120);

    // Delete product with child SKUs -> 409 IN_USE
    const delRes = await apiRequest(`/api/products/${product.id}`, {
      method: 'DELETE',
    });
    expect(delRes.response.status).toBe(409);
    const delBody = (await delRes.response.json()) as { code: string };
    expect(delBody.code).toBe('IN_USE');
    expect(skus[0]?.id).toBeGreaterThan(0);
  });
});

describe('4. Stock Movements, Unique Opening Balance & Voiding', () => {
  it('enforces idx_unique_opening_balance on same-day ยกมา and supports atomic voiding', async () => {
    const createRes = await apiRequest('/api/products/with-skus', {
      method: 'POST',
      body: {
        product: { product_code: '6001', pattern: 'พื้น', unit_cost: 80 },
        colors: ['ขาว'],
      },
    });
    const { skus } = (await createRes.response.json()) as {
      skus: Array<{ id: number }>;
    };
    const skuId = skus[0]!.id;

    // First opening balance on 2026-12-01
    const ob1 = await apiRequest('/api/stock/movements', {
      method: 'POST',
      workerEnv: makeLocalEnv('staff@example.com'),
      body: {
        stock_sku_id: skuId,
        movement_type: 'ยกมา',
        quantity: 50,
        occurred_at: '2026-12-01T14:30:00.000Z',
        note: 'Initial count',
      },
    });
    expect(ob1.response.status).toBe(201);
    const ob1Data = (await ob1.response.json()) as {
      movement: { id: number; occurred_at: string; created_by: number };
    };
    expect(ob1Data.movement.occurred_at).toBe('2026-12-01T00:00:00.000Z');
    expect(ob1Data.movement.created_by).toBe(2);

    // Duplicate same-day opening balance -> 409 DUPLICATE_OPENING_BALANCE
    const obDup = await apiRequest('/api/stock/movements', {
      method: 'POST',
      body: {
        stock_sku_id: skuId,
        movement_type: 'ยกมา',
        quantity: 60,
        occurred_at: '2026-12-01T23:59:59.000Z',
      },
    });
    expect(obDup.response.status).toBe(409);
    const dupBody = (await obDup.response.json()) as { code: string };
    expect(dupBody.code).toBe('DUPLICATE_OPENING_BALANCE');

    // Add Stock In (+10)
    const stockIn = await apiRequest('/api/stock/movements', {
      method: 'POST',
      body: {
        stock_sku_id: skuId,
        movement_type: 'รับเข้า',
        quantity: 10,
        occurred_at: '2026-12-02T09:00:00.000Z',
      },
    });
    expect(stockIn.response.status).toBe(201);

    // Check current stock (50 + 10 = 60) and actor display name in ledger
    const currentRes = await apiRequest('/api/stock/current');
    const currentData = (await currentRes.response.json()) as {
      items: Array<{ stock_sku_id: number; current_stock: number }>;
    };
    expect(currentData.items.find((i) => i.stock_sku_id === skuId)?.current_stock).toBe(60);

    const ledgerRes = await apiRequest(`/api/stock/movements?skuId=${skuId}`);
    const ledgerData = (await ledgerRes.response.json()) as {
      movements: Array<{ source_id: number; created_by_name: string | null }>;
    };
    expect(
      ledgerData.movements.find((m) => m.source_id === ob1Data.movement.id)?.created_by_name,
    ).toBe('Staff Bob');

    // Void opening balance -> 200; second void -> 409; re-creating same-day opening balance -> 201
    const void1 = await apiRequest(`/api/stock/movements/${ob1Data.movement.id}/void`, {
      method: 'POST',
      body: { void_reason: 'Recount needed' },
    });
    expect(void1.response.status).toBe(200);

    const void2 = await apiRequest(`/api/stock/movements/${ob1Data.movement.id}/void`, {
      method: 'POST',
      body: { void_reason: 'Duplicate void' },
    });
    expect(void2.response.status).toBe(409);

    const obRetry = await apiRequest('/api/stock/movements', {
      method: 'POST',
      body: {
        stock_sku_id: skuId,
        movement_type: 'ยกมา',
        quantity: 55,
        occurred_at: '2026-12-01T08:00:00.000Z',
      },
    });
    expect(obRetry.response.status).toBe(201);
  });
});

describe('5. Marketplace Imports, 2,500-Line Cap, Manual Override Preservation & Batch Delete', () => {
  it('rejects >2,500 lines with 400, preserves manual_override on re-import, and deletes batch atomically', async () => {
    const createRes = await apiRequest('/api/products/with-skus', {
      method: 'POST',
      body: {
        product: { product_code: '7001', pattern: 'ช้าง', unit_cost: 100, sale_price: 220 },
        colors: ['ขาว', 'ดำ'],
      },
    });
    const { skus } = (await createRes.response.json()) as {
      skus: Array<{ id: number; color: string }>;
    };
    const blackSkuId = skus.find((s) => s.color === 'ดำ')!.id;

    // 2,501 lines -> 400
    const tooManyLines = Array.from({ length: 2501 }, (_, idx) => ({
      channel: 'Shopee' as const,
      order_id: `ORD-${idx}`,
      line_key: `sku#${idx}`,
      order_date: '2026-12-01T00:00:00.000Z',
      order_status_raw: 'สำเร็จแล้ว',
      seller_sku_raw: '7001-ช้าง-ขาว',
      product_name_raw: 'Pants',
      variation_raw: 'ขาว',
      quantity: 1,
      returned_qty: 0,
    }));
    const capRes = await apiRequest('/api/imports', {
      method: 'POST',
      body: {
        channel: 'Shopee',
        period_label: '2026-12',
        lines: tooManyLines,
      },
    });
    expect(capRes.response.status).toBe(400);

    // Import 1: one matched line, one unmatched line
    const imp1 = await apiRequest('/api/imports', {
      method: 'POST',
      body: {
        channel: 'Shopee',
        period_label: '2026-12',
        filename: 'batch1.xlsx',
        affects_stock: true,
        lines: [
          {
            channel: 'Shopee',
            order_id: 'SHP-1',
            line_key: '7001-ช้าง-ขาว#1',
            order_date: '2026-12-03T10:00:00.000Z',
            order_status_raw: 'สำเร็จแล้ว',
            seller_sku_raw: '7001-ช้าง-ขาว',
            product_name_raw: 'Elephant Pants',
            variation_raw: 'ขาว',
            quantity: 3,
            returned_qty: 0,
          },
          {
            channel: 'Shopee',
            order_id: 'SHP-2',
            line_key: 'UNKNOWN-SKU#1',
            order_date: '2026-12-03T11:00:00.000Z',
            order_status_raw: 'สำเร็จแล้ว',
            seller_sku_raw: 'MYSTERY-BLK',
            product_name_raw: 'Unknown Item',
            variation_raw: 'ดำ',
            quantity: 2,
            returned_qty: 0,
          },
        ],
      },
    });
    expect(imp1.response.status).toBe(201);
    const imp1Data = (await imp1.response.json()) as {
      batchId: number;
      insertedCount: number;
      updatedCount: number;
      unresolvedCount: number;
    };
    expect(imp1Data.insertedCount).toBe(2);
    expect(imp1Data.unresolvedCount).toBe(1);

    // Manually resolve SHP-2 to blackSkuId (sets manual_override = 1)
    const attnRes = await apiRequest('/api/attention?filter=unmatched_sku');
    const attnData = (await attnRes.response.json()) as {
      lines: Array<{ id: number; version: number }>;
    };
    expect(attnData.lines).toHaveLength(1);
    const unresolvedLine = attnData.lines[0]!;

    const resolveRes = await apiRequest(`/api/attention/${unresolvedLine.id}/resolve`, {
      method: 'POST',
      body: {
        stock_sku_id: blackSkuId,
        version: unresolvedLine.version,
        save_sku_alias: false,
      },
    });
    expect(resolveRes.response.status).toBe(200);

    // Import 2 re-imports SHP-2 with different raw SKU -> manual_override = 1 must be preserved!
    const imp2 = await apiRequest('/api/imports', {
      method: 'POST',
      body: {
        channel: 'Shopee',
        period_label: '2026-12',
        filename: 'batch2.xlsx',
        affects_stock: true,
        lines: [
          {
            channel: 'Shopee',
            order_id: 'SHP-2',
            line_key: 'UNKNOWN-SKU#1',
            order_date: '2026-12-03T11:00:00.000Z',
            order_status_raw: 'สำเร็จแล้ว',
            seller_sku_raw: 'MYSTERY-BLK',
            product_name_raw: 'Unknown Item',
            variation_raw: 'ดำ',
            quantity: 4,
            returned_qty: 1,
          },
        ],
      },
    });
    expect(imp2.response.status).toBe(201);
    const imp2Data = (await imp2.response.json()) as { batchId: number; updatedCount: number };
    expect(imp2Data.updatedCount).toBe(1);

    const preserved = await testBindings.DB.prepare(
      `SELECT stock_sku_id, manual_override, net_quantity, version, last_batch_id
       FROM sale_lines WHERE order_id = 'SHP-2'`,
    ).first<{
      stock_sku_id: number;
      manual_override: number;
      net_quantity: number;
      version: number;
      last_batch_id: number;
    }>();
    expect(preserved?.stock_sku_id).toBe(blackSkuId);
    expect(preserved?.manual_override).toBe(1);
    expect(preserved?.net_quantity).toBe(3);
    expect(preserved?.last_batch_id).toBe(imp2Data.batchId);

    // Delete batch 2 -> detaches last_batch_id back to created_batch_id (batch 1) atomically
    const delBatch2 = await apiRequest(`/api/imports/batches/${imp2Data.batchId}`, {
      method: 'DELETE',
    });
    expect(delBatch2.response.status).toBe(200);

    const afterDelete = await testBindings.DB.prepare(
      `SELECT created_batch_id, last_batch_id FROM sale_lines WHERE order_id = 'SHP-2'`,
    ).first<{ created_batch_id: number; last_batch_id: number }>();
    expect(afterDelete?.last_batch_id).toBe(imp1Data.batchId);
  });

  it('commits a 200-line batch in a single atomic D1.batch() well within Worker CPU budget', async () => {
    await apiRequest('/api/products/with-skus', {
      method: 'POST',
      body: {
        product: { product_code: '7100', pattern: 'พื้น', unit_cost: 90, sale_price: 180 },
        colors: ['ขาว'],
      },
    });

    const lines = Array.from({ length: 200 }, (_, i) => ({
      channel: 'TikTok' as const,
      order_id: `TT-${i}`,
      line_key: `7100-พื้น-ขาว#1`,
      order_date: '2026-12-04T12:00:00.000Z',
      order_status_raw: 'Completed',
      seller_sku_raw: '7100-พื้น-ขาว',
      product_name_raw: 'Basic Tee',
      variation_raw: 'ขาว',
      quantity: 1,
      returned_qty: 0,
    }));

    const start = Date.now();
    const { response } = await apiRequest('/api/imports', {
      method: 'POST',
      body: {
        channel: 'TikTok',
        period_label: '2026-12',
        filename: 'tiktok-200.xlsx',
        affects_stock: true,
        lines,
      },
    });
    const elapsedMs = Date.now() - start;
    expect(response.status).toBe(201);
    const data = (await response.json()) as { insertedCount: number; unresolvedCount: number };
    expect(data.insertedCount).toBe(200);
    expect(data.unresolvedCount).toBe(0);
    expect(elapsedMs).toBeLessThan(5000);
  });
});

describe('6. Needs Attention Resolve, Quick-Add, Re-Resolve & Aliases CRUD', () => {
  it('handles stale version 409, quick-add atomic resolution, re-resolve, and alias CRUD', async () => {
    // Import 2 unmatched lines with the same seller_sku_raw
    await apiRequest('/api/imports', {
      method: 'POST',
      body: {
        channel: 'Shopee',
        period_label: '2026-12',
        filename: 'unmatched.xlsx',
        affects_stock: true,
        lines: [
          {
            channel: 'Shopee',
            order_id: 'ATTN-1',
            line_key: 'ALIAS-SKU#1',
            order_date: '2026-12-06T00:00:00.000Z',
            order_status_raw: 'สำเร็จแล้ว',
            seller_sku_raw: 'PROMO-BLUE-99',
            product_name_raw: 'Promo Blue',
            variation_raw: 'ฟ้า',
            quantity: 2,
            returned_qty: 0,
          },
          {
            channel: 'Shopee',
            order_id: 'ATTN-2',
            line_key: 'ALIAS-SKU#1',
            order_date: '2026-12-06T01:00:00.000Z',
            order_status_raw: 'สำเร็จแล้ว',
            seller_sku_raw: 'PROMO-BLUE-99',
            product_name_raw: 'Promo Blue',
            variation_raw: 'ฟ้า',
            quantity: 1,
            returned_qty: 0,
          },
        ],
      },
    });

    const list1 = await apiRequest('/api/attention');
    const list1Data = (await list1.response.json()) as {
      lines: Array<{ id: number; order_id: string; version: number }>;
    };
    expect(list1Data.lines).toHaveLength(2);
    const line1 = list1Data.lines.find((l) => l.order_id === 'ATTN-1')!;

    // Quick-add Product + SKU + resolve line1 + save alias -> should also re-match line2!
    const qaRes = await apiRequest(`/api/attention/${line1.id}/quick-add`, {
      method: 'POST',
      body: {
        product_code: '8888',
        pattern: 'พื้น',
        name: 'Promo Shirt',
        color: 'ฟ้า',
        unit_cost: 75,
        sale_price: 159,
        version: line1.version,
        save_sku_alias: true,
        alias_match_type: 'seller_sku',
        channel_scope: 'Shopee',
      },
    });
    expect(qaRes.response.status).toBe(201);
    const qaData = (await qaRes.response.json()) as {
      stockSku: { id: number };
      rematch: { skuUpdatedCount: number };
    };
    expect(qaData.stockSku.id).toBeGreaterThan(0);
    expect(qaData.rematch.skuUpdatedCount).toBe(1);

    // Re-resolve endpoint runs cleanly
    const reRes = await apiRequest('/api/attention/re-resolve', { method: 'POST' });
    expect(reRes.response.status).toBe(200);

    // Stale version on already-resolved line1 -> 409 VERSION_CONFLICT
    const staleResolve = await apiRequest(`/api/attention/${line1.id}/resolve`, {
      method: 'POST',
      workerEnv: makeLocalEnv('staff@example.com'),
      body: {
        stock_sku_id: qaData.stockSku.id,
        version: line1.version, // stale!
      },
    });
    expect(staleResolve.response.status).toBe(409);
    const staleBody = (await staleResolve.response.json()) as {
      code: string;
      updatedByName: string;
    };
    expect(staleBody.code).toBe('VERSION_CONFLICT');
    expect(staleBody.updatedByName).toBe('Owner Alice');

    // Aliases CRUD
    const aliasesList = await apiRequest('/api/aliases');
    const aliasesData = (await aliasesList.response.json()) as {
      aliases: Array<{ id: number; raw_value_norm: string }>;
    };
    expect(aliasesData.aliases.length).toBeGreaterThanOrEqual(1);
    const aliasId = aliasesData.aliases[0]!.id;

    const delAlias = await apiRequest(`/api/aliases/${aliasId}`, {
      method: 'DELETE',
    });
    expect(delAlias.response.status).toBe(200);
  });
});

describe('7. Private R2 Image Pipeline', () => {
  it('validates magic bytes & 2 MB cap, handles 409 orphan cleanup, replaces old key, serves ETag/304/nosniff, and deletes', async () => {
    const createRes = await apiRequest('/api/products/with-skus', {
      method: 'POST',
      body: {
        product: { product_code: '9001', pattern: 'ดอก', unit_cost: 110 },
        colors: ['ขาว'],
      },
    });
    const { skus } = (await createRes.response.json()) as {
      skus: Array<{ id: number; version: number }>;
    };
    const skuId = skus[0]!.id;

    // Invalid magic bytes (PNG header) -> 400
    const badForm = new FormData();
    badForm.append('version', '1');
    badForm.append(
      'file',
      new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])], 'bad.png', {
        type: 'image/png',
      }),
    );
    const badRes = await apiRequest(`/api/stock-skus/${skuId}/image`, {
      method: 'POST',
      rawBody: badForm,
    });
    expect(badRes.response.status).toBe(400);

    // Oversized (> 2 MB) -> 400
    const bigBytes = new Uint8Array(2 * 1024 * 1024 + 16);
    bigBytes.set(makeValidWebpBytes(), 0);
    const bigForm = new FormData();
    bigForm.append('version', '1');
    bigForm.append('file', new File([bigBytes], 'huge.webp', { type: 'image/webp' }));
    const bigRes = await apiRequest(`/api/stock-skus/${skuId}/image`, {
      method: 'POST',
      rawBody: bigForm,
    });
    expect(bigRes.response.status).toBe(400);

    // Valid WebP upload (version 1 -> 2)
    const webpForm = new FormData();
    webpForm.append('version', '1');
    webpForm.append(
      'file',
      new File([makeValidWebpBytes()], 'photo.webp', { type: 'image/webp' }),
    );
    const up1 = await apiRequest(`/api/stock-skus/${skuId}/image`, {
      method: 'POST',
      rawBody: webpForm,
    });
    expect(up1.response.status).toBe(200);
    const up1Data = (await up1.response.json()) as {
      image_rel_path: string;
      sku: { version: number };
    };
    expect(up1Data.image_rel_path).toMatch(new RegExp(`^skus/${skuId}/[0-9a-f-]+\\.webp$`));
    expect(up1Data.sku.version).toBe(2);

    // Serve image with Cache-Control: private, no-cache, ETag, X-Content-Type-Options: nosniff
    const getImg = await apiRequest(`/api/images/${up1Data.image_rel_path}`);
    expect(getImg.response.status).toBe(200);
    expect(getImg.response.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(getImg.response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const etag = getImg.response.headers.get('ETag');
    expect(etag).toBeTruthy();

    // Conditional If-None-Match -> 304 Not Modified
    const get304 = await apiRequest(`/api/images/${up1Data.image_rel_path}`, {
      headers: { 'If-None-Match': etag! },
    });
    expect(get304.response.status).toBe(304);

    // Stale version 1 upload -> 409 VERSION_CONFLICT and orphan R2 object cleaned up
    const staleForm = new FormData();
    staleForm.append('version', '1');
    staleForm.append(
      'file',
      new File([makeValidJpegBytes()], 'stale.jpg', { type: 'image/jpeg' }),
    );
    const staleUp = await apiRequest(`/api/stock-skus/${skuId}/image`, {
      method: 'POST',
      rawBody: staleForm,
    });
    expect(staleUp.response.status).toBe(409);

    const listAfterStale = await testBindings.R2.list({ prefix: `skus/${skuId}/` });
    expect(listAfterStale.objects.map((o) => o.key)).toEqual([up1Data.image_rel_path]);

    // Replace with JPEG (version 2 -> 3) -> old WebP key deleted via waitUntil
    const jpegForm = new FormData();
    jpegForm.append('version', '2');
    jpegForm.append(
      'file',
      new File([makeValidJpegBytes()], 'photo.jpg', { type: 'image/jpeg' }),
    );
    const up2 = await apiRequest(`/api/stock-skus/${skuId}/image`, {
      method: 'POST',
      rawBody: jpegForm,
    });
    expect(up2.response.status).toBe(200);
    const up2Data = (await up2.response.json()) as {
      image_rel_path: string;
      sku: { version: number };
    };
    expect(up2Data.image_rel_path).toMatch(new RegExp(`^skus/${skuId}/[0-9a-f-]+\\.jpg$`));
    expect(await testBindings.R2.head(up1Data.image_rel_path)).toBeNull();
    expect(await testBindings.R2.head(up2Data.image_rel_path)).not.toBeNull();

    // Delete image (version 3 -> 4) -> clears image_rel_path and deletes R2 object
    const delImg = await apiRequest(`/api/stock-skus/${skuId}/image?version=3`, {
      method: 'DELETE',
    });
    expect(delImg.response.status).toBe(200);
    expect(await testBindings.R2.head(up2Data.image_rel_path)).toBeNull();
  });
});

describe('8. Dashboard & Full JSON Export', () => {
  it('computes dashboard summary and exports all 10 tables with schema_version: 1', async () => {
    await apiRequest('/api/products/with-skus', {
      method: 'POST',
      body: {
        product: { product_code: '9500', pattern: 'ช้าง', unit_cost: 100, sale_price: 250 },
        colors: ['ขาว'],
      },
    });

    await apiRequest('/api/imports', {
      method: 'POST',
      body: {
        channel: 'Shopee',
        period_label: '2026-12',
        filename: 'dash.xlsx',
        affects_stock: true,
        lines: [
          {
            channel: 'Shopee',
            order_id: 'DASH-1',
            line_key: '9500-ช้าง-ขาว#1',
            order_date: '2026-12-10T10:00:00.000Z',
            order_status_raw: 'สำเร็จแล้ว',
            seller_sku_raw: '9500-ช้าง-ขาว',
            product_name_raw: 'Elephant Pants',
            variation_raw: 'ขาว',
            quantity: 4,
            returned_qty: 1,
          },
        ],
      },
    });

    const dashRes = await apiRequest('/api/dashboard?granularity=day');
    expect(dashRes.response.status).toBe(200);
    const dash = (await dashRes.response.json()) as {
      net_units_sold: number;
      total_cogs: number;
      total_estimated_revenue: number;
    };
    expect(dash.net_units_sold).toBe(3);
    expect(dash.total_cogs).toBe(300);
    expect(dash.total_estimated_revenue).toBe(750);

    const expRes = await apiRequest('/api/export/json');
    expect(expRes.response.status).toBe(200);
    const exported = (await expRes.response.json()) as {
      schema_version: number;
      exported_at: string;
      tables: Record<string, unknown[]>;
    };
    expect(exported.schema_version).toBe(1);
    expect(typeof exported.exported_at).toBe('string');
    expect(Object.keys(exported.tables).sort()).toEqual([
      'channels',
      'colors',
      'import_batches',
      'patterns',
      'products',
      'sale_lines',
      'sku_aliases',
      'stock_movements',
      'stock_skus',
      'users',
    ]);
    expect(exported.tables.users).toHaveLength(3);
  });
});
