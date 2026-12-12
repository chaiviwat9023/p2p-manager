import type { MiddlewareHandler } from 'hono';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { forbidden, unauthorized } from '../lib/errors';
import type { AppEnv, AuthUser } from '../types';

type RemoteJWKSetFn = ReturnType<typeof createRemoteJWKSet>;

// Isolate-scoped JWKS cache keyed by normalized CF_ACCESS_TEAM_DOMAIN
const jwksCache = new Map<string, RemoteJWKSetFn>();

const AuthUserRowSchema = z.object({
  id: z.number().int().positive(),
  email: z.string().min(1),
  display_name: z.string().min(1),
  role: z.enum(['owner', 'staff']),
  status: z.enum(['active', 'inactive']),
});

function normalizeTeamDomain(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getRemoteJWKSet(teamDomain: string): RemoteJWKSetFn {
  const existing = jwksCache.get(teamDomain);
  if (existing) {
    return existing;
  }
  const jwksUrl = new URL(`${teamDomain}/cdn-cgi/access/certs`);
  const jwks = createRemoteJWKSet(jwksUrl);
  jwksCache.set(teamDomain, jwks);
  return jwks;
}

export function clearJwksCache(): void {
  jwksCache.clear();
}

function isLoopbackHostname(requestUrl: string): boolean {
  try {
    const hostname = new URL(requestUrl).hostname;
    return hostname === 'localhost' || hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

async function resolveVerifiedEmail(
  requestUrl: string,
  jwtHeader: string | undefined,
  env: AppEnv['Bindings'],
): Promise<string | null> {
  // Local dev bypass is permitted ONLY when ENVIRONMENT === 'local',
  // DEV_AUTH_BYPASS_EMAIL is configured, and the request targets loopback.
  if (
    env.ENVIRONMENT === 'local' &&
    typeof env.DEV_AUTH_BYPASS_EMAIL === 'string' &&
    env.DEV_AUTH_BYPASS_EMAIL.trim().length > 0 &&
    isLoopbackHostname(requestUrl)
  ) {
    return env.DEV_AUTH_BYPASS_EMAIL.trim().toLowerCase();
  }

  if (!jwtHeader || jwtHeader.trim().length === 0) {
    return null;
  }

  const teamDomain = normalizeTeamDomain(env.CF_ACCESS_TEAM_DOMAIN ?? '');
  const audience = (env.CF_ACCESS_AUD ?? '').trim();
  if (!teamDomain || !audience) {
    return null;
  }

  try {
    const jwks = getRemoteJWKSet(teamDomain);
    const { payload } = await jwtVerify(jwtHeader.trim(), jwks, {
      algorithms: ['RS256'],
      issuer: teamDomain,
      audience,
    });

    if (typeof payload.email !== 'string') {
      return null;
    }
    const email = payload.email.trim().toLowerCase();
    return email.length > 0 ? email : null;
  } catch {
    return null;
  }
}

async function findUserByEmail(
  db: D1Database,
  email: string,
): Promise<AuthUser | null> {
  const row = await db
    .prepare(
      `SELECT id, email, display_name, role, status
       FROM users
       WHERE email = ?
       LIMIT 1`,
    )
    .bind(email)
    .first();

  if (!row) {
    return null;
  }

  const parsed = AuthUserRowSchema.safeParse(row);
  if (!parsed.success) {
    return null;
  }
  return parsed.data;
}

export const authMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const jwtHeader = c.req.header('Cf-Access-Jwt-Assertion');
  const verifiedEmail = await resolveVerifiedEmail(c.req.url, jwtHeader, c.env);

  if (!verifiedEmail) {
    return unauthorized(c, 'Missing or invalid Cloudflare Access token.');
  }

  const user = await findUserByEmail(c.env.DB, verifiedEmail);
  if (!user || user.status !== 'active') {
    return forbidden(c, 'User is not authorized or has been deactivated.');
  }

  c.set('currentUser', user);
  await next();
};
