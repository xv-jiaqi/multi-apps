import { Injectable } from '@nestjs/common';
import { initTRPC, TRPCError } from '@trpc/server';
import {
  ADMIN_CATALOG_ERROR_CODES,
  APP_ERROR_CODES,
  appErrorMessage,
  isAppErrorCode,
  t,
  type AdminCatalogErrorCode,
} from '@repo/shared';
import type { WriteRateLimitName } from '../bootstrap/rate-limiters';
import type { TrpcContext } from './context';
import { isActiveAdmin } from './active-admin';
import type { UserRateLimitCause } from './user-rate-limit-headers';

const ADMIN_CATALOG_ERROR_CODE_SET = new Set<string>(ADMIN_CATALOG_ERROR_CODES);
const IMPORT_ROW_STATUS_SET = new Set(['created', 'updated', 'unchanged', 'error']);
const IMPORT_ROW_TYPE_SET = new Set(['series', 'card']);
type ImportRowTaxonomyKey = 'categorySlug' | 'releaseDate' | 'subsetSlug' | 'cardNumber';
const IMPORT_ROW_TAXONOMY_KEYS: readonly ImportRowTaxonomyKey[] = [
  'categorySlug',
  'releaseDate',
  'subsetSlug',
  'cardNumber',
];

export interface SanitizedImportRowError {
  path: string;
  code: AdminCatalogErrorCode;
}

export interface SanitizedImportRow {
  row: {
    row: number;
    type: 'series' | 'card';
    slug: string | null;
    name: string | null;
    seriesSlug?: string | null;
    categorySlug?: string;
    releaseDate?: string;
    subsetSlug?: string;
    cardNumber?: string;
  };
  status: 'created' | 'updated' | 'unchanged' | 'error';
  errors: SanitizedImportRowError[];
}

export interface AdminCatalogErrorDetails {
  code?: AdminCatalogErrorCode;
  cardCount?: number;
  commentCount?: number;
  rows?: SanitizedImportRow[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeErrorCode(value: unknown): AdminCatalogErrorCode | undefined {
  return typeof value === 'string' && ADMIN_CATALOG_ERROR_CODE_SET.has(value)
    ? (value as AdminCatalogErrorCode)
    : undefined;
}

function sanitizeNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function sanitizeRows(value: unknown): SanitizedImportRow[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const rows: SanitizedImportRow[] = [];
  for (const item of value) {
    if (!isPlainObject(item) || !isPlainObject(item.row)) return undefined;
    const row = item.row;
    const rowNumber = sanitizeNonNegativeInteger(row.row);
    if (rowNumber === undefined) return undefined;
    if (typeof row.type !== 'string' || !IMPORT_ROW_TYPE_SET.has(row.type)) return undefined;
    if (row.slug !== null && typeof row.slug !== 'string') return undefined;
    if (row.name !== null && typeof row.name !== 'string') return undefined;
    if (
      row.seriesSlug !== undefined &&
      row.seriesSlug !== null &&
      typeof row.seriesSlug !== 'string'
    ) {
      return undefined;
    }
    const taxonomy: Partial<Record<ImportRowTaxonomyKey, string>> = {};
    for (const key of IMPORT_ROW_TAXONOMY_KEYS) {
      const value = row[key];
      if (value === undefined) continue;
      if (typeof value !== 'string') return undefined;
      taxonomy[key] = value;
    }
    if (typeof item.status !== 'string' || !IMPORT_ROW_STATUS_SET.has(item.status)) {
      return undefined;
    }
    if (!Array.isArray(item.errors)) return undefined;

    const errors: SanitizedImportRowError[] = [];
    for (const error of item.errors) {
      if (!isPlainObject(error) || typeof error.path !== 'string') return undefined;
      const code = sanitizeErrorCode(error.code);
      if (!code) return undefined;
      errors.push({ path: error.path, code });
    }

    rows.push({
      row: {
        row: rowNumber,
        type: row.type as 'series' | 'card',
        slug: row.slug,
        name: row.name,
        ...(row.seriesSlug !== undefined ? { seriesSlug: row.seriesSlug } : {}),
        ...taxonomy,
      },
      status: item.status as SanitizedImportRow['status'],
      errors,
    });
  }

  return rows;
}

const INTERNAL_MESSAGE_PATTERN =
  /prisma|invocation|is not valid JSON|Unexpected token|node_modules|syntaxerror|\n\s+at\s+/i;

function hasInternalCause(cause: unknown, depth: number): boolean {
  if (depth > 5 || typeof cause !== 'object' || cause === null) return false;
  if (cause instanceof Error) {
    if (
      cause.name.startsWith('Prisma') ||
      cause.name === 'SyntaxError' ||
      cause.name === 'URIError'
    ) {
      return true;
    }
  }
  if ('cause' in cause) return hasInternalCause(cause.cause, depth + 1);
  return false;
}

function publicErrorMessage(
  message: string,
  code: string,
  httpStatus: number | undefined,
  cause: unknown,
): string {
  if (process.env.NODE_ENV !== 'production') return message;
  const serverFailure =
    code === 'INTERNAL_SERVER_ERROR' || (typeof httpStatus === 'number' && httpStatus >= 500);
  if (serverFailure || hasInternalCause(cause, 0) || INTERNAL_MESSAGE_PATTERN.test(message)) {
    return t('zh-CN', 'error.internal');
  }
  return message;
}

function readAppCode(cause: unknown): string | undefined {
  if (typeof cause !== 'object' || cause === null || !('appCode' in cause)) return undefined;
  return isAppErrorCode(cause.appCode) ? cause.appCode : undefined;
}

function isZodCause(cause: unknown): boolean {
  if (typeof cause !== 'object' || cause === null) return false;
  const named = cause as { name?: unknown; issues?: unknown };
  return named.name === 'ZodError' || Array.isArray(named.issues);
}

const ZOD_DEFAULT_MESSAGE = /^(?:Too small|Too big|Invalid(?: input)?|Expected |Unrecognized key)/;

export interface PublicSchemaIssue {
  path: Array<string | number>;
  message: string;
  code?: string;
  minimum?: number;
  maximum?: number;
}

export interface PublicZodError {
  formErrors: string[];
  fieldErrors: Record<string, string[]>;
  issues: PublicSchemaIssue[];
}

function publicIssueMessage(message: string): string {
  const trimmed = message.trim();
  if (!trimmed || ZOD_DEFAULT_MESSAGE.test(trimmed)) {
    return appErrorMessage('zh-CN', APP_ERROR_CODES.VALIDATION);
  }
  return trimmed;
}

function schemaIssues(cause: unknown): PublicSchemaIssue[] | undefined {
  if (typeof cause !== 'object' || cause === null) return undefined;
  const named = cause as { name?: unknown; issues?: unknown };
  if (named.name !== 'ZodError' && named.name !== 'SchemaError') return undefined;
  if (!Array.isArray(named.issues) || named.issues.length === 0) return undefined;

  const issues: PublicSchemaIssue[] = [];
  for (const issue of named.issues) {
    if (!isPlainObject(issue)) continue;
    const path = Array.isArray(issue.path)
      ? issue.path.flatMap((part) =>
          typeof part === 'string' || typeof part === 'number' ? [part] : [],
        )
      : [];
    const message = publicIssueMessage(typeof issue.message === 'string' ? issue.message : '');
    const next: PublicSchemaIssue = { path, message };
    if (typeof issue.code === 'string') next.code = issue.code;
    if (typeof issue.minimum === 'number') next.minimum = issue.minimum;
    if (typeof issue.maximum === 'number') next.maximum = issue.maximum;
    issues.push(next);
  }
  return issues.length > 0 ? issues : undefined;
}

function publicZodError(issues: PublicSchemaIssue[]): PublicZodError {
  const formErrors: string[] = [];
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of issues) {
    const head = issue.path[0];
    if (head === undefined) {
      formErrors.push(issue.message);
      continue;
    }
    const key = String(head);
    fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
  }
  return { formErrors, fieldErrors, issues };
}

function resolvedAppCode(error: { code: string; cause?: unknown }): string {
  const fromCause = readAppCode(error.cause);
  if (fromCause) return fromCause;
  if (isZodCause(error.cause)) return APP_ERROR_CODES.VALIDATION;
  if (isAppErrorCode(error.code)) return error.code;
  return APP_ERROR_CODES.UNKNOWN;
}

function sanitizeCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** Public user row returned with ALREADY_BANNED / NOT_BANNED so the table can update in place. */
function sanitizeGovernanceSubject(value: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(value)) return undefined;
  if (typeof value.id !== 'string' || typeof value.username !== 'string') return undefined;
  if (typeof value.email !== 'string' || typeof value.role !== 'string') return undefined;
  if (typeof value.createdAt !== 'string') return undefined;
  if (value.bannedAt !== null && typeof value.bannedAt !== 'string') return undefined;
  let bannedBy: { username: string } | null = null;
  if (value.bannedBy !== null) {
    if (!isPlainObject(value.bannedBy) || typeof value.bannedBy.username !== 'string') {
      return undefined;
    }
    bannedBy = { username: value.bannedBy.username };
  }
  if (!isPlainObject(value.counts)) return undefined;
  const topics = sanitizeCount(value.counts.topics);
  const replies = sanitizeCount(value.counts.replies);
  const comments = sanitizeCount(value.counts.comments);
  const listings = sanitizeCount(value.counts.listings);
  if (
    topics === undefined ||
    replies === undefined ||
    comments === undefined ||
    listings === undefined
  ) {
    return undefined;
  }
  return {
    id: value.id,
    username: value.username,
    email: value.email,
    role: value.role,
    createdAt: value.createdAt,
    bannedAt: value.bannedAt,
    bannedBy,
    counts: { topics, replies, comments, listings },
  };
}

function sanitizeAdminCatalogError(cause: unknown): AdminCatalogErrorDetails | undefined {
  if (!isPlainObject(cause)) return undefined;

  const details: AdminCatalogErrorDetails = {};
  const code = sanitizeErrorCode(cause.code);
  if (code) details.code = code;

  const cardCount = sanitizeNonNegativeInteger(cause.cardCount);
  if (cardCount !== undefined) details.cardCount = cardCount;

  const commentCount = sanitizeNonNegativeInteger(cause.commentCount);
  if (commentCount !== undefined) details.commentCount = commentCount;

  const rows = sanitizeRows(cause.rows);
  if (rows) details.rows = rows;

  return Object.keys(details).length > 0 ? details : undefined;
}

/** Signed-in account with an active ban (CH-209). Shared by activeUserProcedure and adminProcedure. */
function userBanned(): TRPCError {
  return new TRPCError({
    code: 'FORBIDDEN',
    message: '账号已被封禁',
    cause: { appCode: APP_ERROR_CODES.USER_BANNED },
  });
}

/** Bearer token missing, revoked, or no longer matching tokenVersion. */
function sessionRejected(): TRPCError {
  return new TRPCError({
    code: 'UNAUTHORIZED',
    cause: { appCode: APP_ERROR_CODES.UNAUTHORIZED },
  });
}

/**
 * Same body as the IP layer's 429 once formatted: appCode and zh copy (CH-227 §2).
 * `layer` and `retryAfterSeconds` stay on the cause, which the error formatter
 * does not serialize; userRateLimitResponseMeta reads them for the headers (CH-228).
 */
function userRateLimited({ retryAfterSeconds }: { retryAfterSeconds: number }): TRPCError {
  const cause: UserRateLimitCause = {
    appCode: APP_ERROR_CODES.TOO_MANY_REQUESTS,
    layer: 'user',
    retryAfterSeconds,
  };
  return new TRPCError({
    code: 'TOO_MANY_REQUESTS',
    message: t('zh-CN', 'error.app.TOO_MANY_REQUESTS'),
    cause,
  });
}

const trpc = initTRPC.context<TrpcContext>().create({
  errorFormatter({ shape, error }) {
    const adminCatalogError = sanitizeAdminCatalogError(error.cause);
    const subject = isPlainObject(error.cause)
      ? sanitizeGovernanceSubject(error.cause.subject)
      : undefined;
    const appCode = resolvedAppCode(error);
    const issues = error.code === 'BAD_REQUEST' ? schemaIssues(error.cause) : undefined;
    const validationMessage = appErrorMessage('zh-CN', APP_ERROR_CODES.VALIDATION);
    const data = {
      ...shape.data,
      ...(issues ? { zodError: publicZodError(issues) } : {}),
      ...(adminCatalogError ? { adminCatalogError } : {}),
      ...(subject ? { subject } : {}),
      appCode,
    };
    if (issues && typeof data.stack === 'string' && shape.message) {
      data.stack = data.stack.split(shape.message).join(validationMessage);
    }
    if (process.env.NODE_ENV === 'production') {
      delete data.stack;
    }
    return {
      ...shape,
      message: issues
        ? validationMessage
        : publicErrorMessage(shape.message, error.code, shape.data.httpStatus, error.cause),
      data,
    };
  },
});

type TrpcRouterBuilder = typeof trpc.router;
type TrpcMergeRouters = typeof trpc.mergeRouters;
type TrpcMiddleware = typeof trpc.middleware;
type TrpcProcedure = typeof trpc.procedure;

/**
 * TrpcBase wraps a shared tRPC builder instance so that feature modules can
 * declare their own routers via NestJS DI while reusing the same `t` factory.
 */
@Injectable()
export class TrpcBase {
  readonly router: TrpcRouterBuilder = trpc.router;
  readonly mergeRouters: TrpcMergeRouters = trpc.mergeRouters;
  readonly middleware: TrpcMiddleware = trpc.middleware;
  readonly procedure: TrpcProcedure = trpc.procedure;

  readonly authedProcedure: TrpcProcedure = trpc.procedure.use(({ ctx, next }) => {
    if (!ctx.user) {
      throw sessionRejected();
    }
    return next({ ctx: { ...ctx, user: ctx.user } });
  }) as unknown as TrpcProcedure;

  readonly adminProcedure: TrpcProcedure = trpc.procedure.use(({ ctx, next }) => {
    if (!ctx.user) {
      throw sessionRejected();
    }
    if (ctx.user.role !== 'admin') {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: '仅管理员可管理内容',
        cause: { appCode: APP_ERROR_CODES.FORBIDDEN },
      });
    }
    // Item 29: the same session row that carries the role carries bannedAt.
    if (!isActiveAdmin(ctx.user)) {
      throw userBanned();
    }
    return next({
      ctx: {
        ...ctx,
        user: ctx.user,
        adminUser: { id: ctx.user.sub, role: ctx.user.role },
      },
    });
  }) as unknown as TrpcProcedure;

  /** Signed-in user who is not banned. Reads bannedAt from the context user row. */
  readonly activeUserProcedure: TrpcProcedure = trpc.procedure.use(({ ctx, next }) => {
    if (!ctx.user) {
      throw sessionRejected();
    }
    if (ctx.user.bannedAt) {
      throw userBanned();
    }
    return next({ ctx: { ...ctx, user: ctx.user } });
  }) as unknown as TrpcProcedure;

  /**
   * Per-user write quota (CH-227 27-B). Chain it right after
   * activeUserProcedure / authedProcedure and before `.input()`, so a 401 or a
   * ban never counts and a call that fails validation still does. tRPC runs
   * this once per call, so each batch slot counts on its own.
   */
  userRateLimit(name: WriteRateLimitName) {
    return trpc.middleware(async ({ ctx, next }) => {
      if (!ctx.user) throw sessionRejected();
      if (!ctx.userRateLimit) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'user rate limit missing' });
      }
      const verdict = await ctx.userRateLimit.hit(name, ctx.user.sub);
      if (verdict.limited) {
        ctx.req.log?.warn(
          { layer: 'user', rateLimit: name, totalHits: verdict.totalHits, limit: verdict.limit },
          'rate limit exceeded',
        );
        throw userRateLimited({ retryAfterSeconds: verdict.retryAfterSeconds });
      }
      return next();
    });
  }
}
