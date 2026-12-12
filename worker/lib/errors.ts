import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import type { AppEnv } from '../types';

export type ApiErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'DUPLICATE_SKU'
  | 'DUPLICATE_OPENING_BALANCE'
  | 'IN_USE'
  | 'CONFLICT'
  | 'INTERNAL_ERROR';

export interface ApiErrorBody {
  code: ApiErrorCode;
  error: string;
  details?: unknown;
}

export interface VersionConflictBody<T = unknown> {
  code: 'VERSION_CONFLICT';
  error: string;
  latest: T;
  updatedByName: string | null;
}

export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ApiErrorCode;
  readonly details?: unknown;

  constructor(options: {
    status: ContentfulStatusCode;
    code: ApiErrorCode;
    message: string;
    details?: unknown;
  }) {
    super(options.message);
    this.name = 'ApiError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
  }
}

export class VersionConflictError<T = unknown> extends ApiError {
  readonly latest: T;
  readonly updatedByName: string | null;

  constructor(options: {
    latest: T;
    updatedByName: string | null;
    message?: string;
  }) {
    super({
      status: 409,
      code: 'VERSION_CONFLICT',
      message:
        options.message ??
        'Record was modified by another user. Reload latest values and try again.',
    });
    this.name = 'VersionConflictError';
    this.latest = options.latest;
    this.updatedByName = options.updatedByName;
  }
}

export function jsonError(
  c: Context<AppEnv>,
  status: ContentfulStatusCode,
  code: ApiErrorCode,
  message: string,
  details?: unknown,
): Response {
  const body: ApiErrorBody =
    details !== undefined ? { code, error: message, details } : { code, error: message };
  return c.json(body, status);
}

export function badRequest(
  c: Context<AppEnv>,
  message: string,
  details?: unknown,
): Response {
  return jsonError(c, 400, 'BAD_REQUEST', message, details);
}

export function validationError(
  c: Context<AppEnv>,
  message: string,
  details?: unknown,
): Response {
  return jsonError(c, 400, 'VALIDATION_ERROR', message, details);
}

export function unauthorized(
  c: Context<AppEnv>,
  message = 'Authentication required.',
): Response {
  return jsonError(c, 401, 'UNAUTHORIZED', message);
}

export function forbidden(
  c: Context<AppEnv>,
  message = 'Access denied.',
): Response {
  return jsonError(c, 403, 'FORBIDDEN', message);
}

export function notFound(
  c: Context<AppEnv>,
  message = 'Resource not found.',
): Response {
  return jsonError(c, 404, 'NOT_FOUND', message);
}

export function versionConflict<T>(
  c: Context<AppEnv>,
  options: {
    latest: T;
    updatedByName: string | null;
    message?: string;
  },
): Response {
  const body: VersionConflictBody<T> = {
    code: 'VERSION_CONFLICT',
    error:
      options.message ??
      'Record was modified by another user. Reload latest values and try again.',
    latest: options.latest,
    updatedByName: options.updatedByName,
  };
  return c.json(body, 409);
}

export function duplicateSku(c: Context<AppEnv>, message: string): Response {
  return jsonError(c, 409, 'DUPLICATE_SKU', message);
}

export function duplicateOpeningBalance(
  c: Context<AppEnv>,
  message = 'An opening balance already exists for this SKU on the same date.',
): Response {
  return jsonError(c, 409, 'DUPLICATE_OPENING_BALANCE', message);
}

export function inUse(c: Context<AppEnv>, message: string): Response {
  return jsonError(c, 409, 'IN_USE', message);
}

export function conflict(
  c: Context<AppEnv>,
  message: string,
  details?: unknown,
): Response {
  return jsonError(c, 409, 'CONFLICT', message, details);
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    const causeMsg =
      err.cause instanceof Error ? ` ${err.cause.message}` : '';
    return `${err.message}${causeMsg}`;
  }
  return String(err);
}

export function isSqliteForeignKeyError(err: unknown): boolean {
  const msg = getErrorMessage(err);
  return (
    msg.includes('SQLITE_CONSTRAINT_FOREIGNKEY') ||
    msg.includes('FOREIGN KEY constraint failed')
  );
}

export function isSqliteUniqueError(err: unknown): boolean {
  const msg = getErrorMessage(err);
  return (
    msg.includes('SQLITE_CONSTRAINT_UNIQUE') ||
    msg.includes('UNIQUE constraint failed')
  );
}

export function parsePositiveIntParam(raw: string): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

export type ParseBodyResult<T> =
  | { ok: true; data: T }
  | { ok: false; response: Response };

export async function parseJsonBody<T>(
  c: Context<AppEnv>,
  schema: z.ZodType<T>,
): Promise<ParseBodyResult<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return {
      ok: false,
      response: badRequest(c, 'Invalid JSON request body.'),
    };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: validationError(
        c,
        'Request validation failed.',
        parsed.error.flatten(),
      ),
    };
  }

  return { ok: true, data: parsed.data };
}

export function handleApiError(c: Context<AppEnv>, err: unknown): Response {
  if (err instanceof HTTPException) {
    return err.getResponse();
  }

  if (err instanceof VersionConflictError) {
    return versionConflict(c, {
      latest: err.latest,
      updatedByName: err.updatedByName,
      message: err.message,
    });
  }

  if (err instanceof ApiError) {
    return jsonError(c, err.status, err.code, err.message, err.details);
  }

  if (isSqliteForeignKeyError(err)) {
    return inUse(c, 'Resource cannot be deleted because it is still in use.');
  }

  return jsonError(c, 500, 'INTERNAL_ERROR', 'Internal server error.');
}
