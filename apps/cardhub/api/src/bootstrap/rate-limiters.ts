import { Logger } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import rateLimit, {
  ipKeyGenerator,
  MemoryStore,
  type ClientRateLimitInfo,
  type Store,
} from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { APP_ERROR_CODES, loginInput, requestPasswordResetInput, t } from '@repo/shared';

type TrpcCallRequest = {
  path?: string;
  originalUrl?: string;
  url?: string;
  query?: unknown;
};

type RateLimitConfig = {
  windowMs: number;
  limit: number;
  skip: (req: TrpcCallRequest) => boolean;
};

type RateLimitOverrideConfig = Pick<RateLimitConfig, 'windowMs' | 'limit'>;

export type RateLimitName =
  | 'authMutation'
  | 'commentCreate'
  | 'forumTopicCreate'
  | 'forumReplyCreate'
  | 'listingPublish'
  | 'reportCreate'
  | 'collectionUpsert'
  | 'uploadCreatePresignedPut'
  | 'miniappVisit';

/** Write limiters. Each has a per-user layer and an IP fallback layer. */
export type WriteRateLimitName = Exclude<RateLimitName, 'authMutation'>;

/**
 * createApp `rateLimitOverrides`: the per-user layer for the write procedures, and
 * the IP + account buckets for authMutation (which has no user layer).
 */
export type RateLimitOverrides = Partial<Record<RateLimitName, Partial<RateLimitOverrideConfig>>>;

/** createApp `ipRateLimitOverrides`: the IP fallback layer of the write procedures. */
export type IpRateLimitOverrides = Partial<
  Record<WriteRateLimitName, Partial<RateLimitOverrideConfig>>
>;

type MountedRateLimiter = {
  path: string;
  middleware: RequestHandler;
};

// ipKeyGenerator collapses IPv6 prefixes so attackers can't rotate the
// last 64 bits to bypass the limit (the helper is mandatory in
// express-rate-limit 8.x — see ERR_ERL_KEY_GEN_IPV6). We wrap it so each
// limiter doesn't have to re-do the `req.ip ?? 'unknown'` dance.
const ipKey = (req: { ip?: string | undefined }): string => ipKeyGenerator(req.ip ?? 'unknown');
const urlDoesNotInclude =
  (needle: string) =>
  (req: { originalUrl?: string; url?: string }): boolean =>
    !(req.originalUrl ?? req.url ?? '').includes(needle);

/**
 * Procedures the auth IP limiter counts. A batch with more than one of these
 * is rejected before any procedure runs.
 */
const AUTH_WRITE_PROCEDURES = new Set([
  'auth.register',
  'auth.login',
  'auth.changePassword',
  'auth.requestPasswordReset',
  'auth.resetPassword',
]);

/**
 * Same-tick query batch measured on the authenticated /me page:
 * auth.me, users.me, listings.mine, users.myTopics, users.myComments,
 * collection.progress, collection.list (7). Login, register, and
 * changePassword are each one mutation. The miniapp client does not batch.
 * 10 sits above that maximum. tRPC rejects a larger batch only when this
 * is also passed to createExpressMiddleware.
 */
export const TRPC_MAX_BATCH_SIZE = 10;

/** In-process fallback entries. A full window refuses new keys instead of evicting. */
export const MEMORY_FALLBACK_MAX_ENTRIES = 100_000;

/** Label mixed into the JWT secret before it is used as an account-key HMAC key. */
export const AUTH_ACCOUNT_KEY_LABEL = 'rl:authAccount:v1';

export type ParsedTrpcProcedures =
  | { ok: true; procedures: string[]; batch: boolean }
  | { ok: false };

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/**
 * `batch=1` is the only case where tRPC splits the path. The value is the
 * first query entry, matching `URLSearchParams.get`.
 */
function isBatchCall(req: TrpcCallRequest): boolean {
  const query = asRecord(req.query);
  if (query && Object.prototype.hasOwnProperty.call(query, 'batch')) {
    const value = query.batch;
    const first = Array.isArray(value) ? value[0] : value;
    return first === '1';
  }
  const raw = req.originalUrl ?? req.url ?? '';
  const queryIndex = raw.indexOf('?');
  if (queryIndex < 0) return false;
  return new URLSearchParams(raw.slice(queryIndex + 1)).get('batch') === '1';
}

/**
 * Procedure segment tRPC's Express adapter passes in: the last `/` piece of
 * `req.path` (Express 5 leaves percent-encoding in place). Callers that only
 * have a URL string use the same last piece.
 */
function procedureSegment(req: TrpcCallRequest): string {
  const source =
    typeof req.path === 'string' ? req.path : (req.originalUrl ?? req.url ?? '').split('?')[0];
  return (source ?? '').slice((source ?? '').lastIndexOf('/') + 1);
}

/**
 * tRPC decodes the whole procedure segment, then splits on comma only for a
 * batch call. A bad escape is a failed parse, not a procedure name.
 */
export function parseTrpcProcedures(req: TrpcCallRequest): ParsedTrpcProcedures {
  let decoded: string;
  try {
    decoded = decodeURIComponent(procedureSegment(req));
  } catch (error) {
    if (error instanceof URIError) return { ok: false };
    throw error;
  }
  const batch = isBatchCall(req);
  return { ok: true, procedures: batch ? decoded.split(',') : [decoded], batch };
}

export type TrpcCallRejection = 'decode' | 'batch-size' | 'auth-writes';

/** Shared by the pre-procedure 400 and the auth rate-limit skip / account key. */
export function trpcCallRejection(req: TrpcCallRequest): TrpcCallRejection | undefined {
  const parsed = parseTrpcProcedures(req);
  if (!parsed.ok) return 'decode';
  if (parsed.batch && parsed.procedures.length > TRPC_MAX_BATCH_SIZE) return 'batch-size';
  let authWrites = 0;
  for (const name of parsed.procedures) {
    if (AUTH_WRITE_PROCEDURES.has(name)) authWrites += 1;
  }
  if (authWrites > 1) return 'auth-writes';
  return undefined;
}

const TRPC_BAD_REQUEST = {
  error: {
    message: t('zh-CN', 'error.app.BAD_REQUEST'),
    code: -32600,
    data: {
      code: 'BAD_REQUEST',
      appCode: APP_ERROR_CODES.BAD_REQUEST,
      httpStatus: 400,
    },
  },
};

/**
 * Runs before rate limiters and before tRPC. A bad procedure path, a batch
 * over {@link TRPC_MAX_BATCH_SIZE}, or more than one auth-write slot is a
 * 400 and does not execute or count any procedure.
 */
export function rejectInvalidTrpcCall(): RequestHandler {
  return (req, res, next) => {
    if (trpcCallRejection(req) === undefined) {
      next();
      return;
    }
    res.status(400).type('application/json').send(TRPC_BAD_REQUEST);
  };
}

function trpcTooManyRequestsError(path: string | undefined) {
  return {
    error: {
      message: t('zh-CN', 'error.app.TOO_MANY_REQUESTS'),
      code: -32029,
      data: {
        code: 'TOO_MANY_REQUESTS',
        appCode: APP_ERROR_CODES.TOO_MANY_REQUESTS,
        httpStatus: 429,
        ...(path ? { path } : {}),
      },
    },
  };
}

export type RateLimitLayer = 'ip' | 'account' | 'user';

/** One structured line per 429, so user-layer and IP-layer hits can be counted apart. */
function logRateLimited(
  req: { log?: { warn(fields: object, message: string): void } },
  fields: { layer: RateLimitLayer; rateLimit: RateLimitName; totalHits?: number; limit?: number },
): void {
  req.log?.warn(fields, 'rate limit exceeded');
}

function trpcRateLimitHandler(layer: RateLimitLayer, name: RateLimitName) {
  return (req: Request, res: Response): void => {
    logRateLimited(req, { layer, rateLimit: name });
    const parsed = parseTrpcProcedures(req);
    if (!parsed.ok) {
      res.status(429).type('application/json').send(trpcTooManyRequestsError(undefined));
      return;
    }
    const payload = parsed.batch
      ? parsed.procedures.map((path) => trpcTooManyRequestsError(path || undefined))
      : trpcTooManyRequestsError(parsed.procedures[0] || undefined);

    res.status(429).type('application/json').send(payload);
  };
}

// tRPC procedures live behind Express middleware, so NestJS guards / the
// ThrottlerGuard do not intercept them. Reads (queries) stay un-throttled.
// The write procedures have two layers (CH-227 §2):
// - user layer: a tRPC middleware after activeUserProcedure / authedProcedure
//   and before `.input()`, keyed by userId. Every call counts, one per batch
//   slot, including calls that then fail input validation. A 401 or a ban is
//   rejected before it, so it never counts against any user.
// - IP fallback: express-rate-limit on /trpc before auth, keyed by IP, counts
//   every HTTP request (401s too), at 10x the user limit.
// Counters live in Redis so API replicas share one bucket. Each limiter has
// its own prefix. When Redis errors, a write falls back to a process-local
// counter with the same limit instead of being allowed through.
//
// Login and requestPasswordReset share a second bucket keyed by a hash of
// the normalized identifier / email. The window matches authMutation
// (60s, 10). There is no lock longer than that window. A successful login
// below the limit deletes the login key. The limiter runs before the
// procedure, so the request that crosses the limit is 429 before the
// password is checked or a reset token is written.
//
// Why per-route limiters instead of a single global one: each mutation has
// a different abuse profile — login attempts deserve a 1-minute window
// while topic creation deserves a 1-hour window. A single limiter would
// either be too lax to deter spam or too strict to be usable.
export const RATE_LIMIT_KEY_PREFIX = 'cardhub:rl:v1:';

export function defaultRateLimitPrefix(): string {
  if (process.env.NODE_ENV === 'test') return `cardhub:rl:test:${randomUUID()}:`;
  return RATE_LIMIT_KEY_PREFIX;
}

export function rateLimitStorePrefix(name: RateLimitName, base: string): string {
  return `${base}${name}:`;
}

type RateLimitRedis = {
  sendCommand(args: readonly string[]): Promise<unknown>;
};

const rateLimitLogger = new Logger('RateLimit');

function storeLog(error: unknown, message?: string): void {
  const detail = error instanceof Error ? error.message : '';
  const text =
    message && detail ? `${message}: ${detail}` : message || detail || 'rate limit store error';
  rateLimitLogger.warn(text);
}

const redisStoreLogger = {
  error: storeLog,
  warn: storeLog,
};

function isRedisData(value: unknown): value is boolean | number | string {
  return typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string';
}

function toRedisReply(value: unknown): RedisReply {
  if (value === null || value === undefined) return false;
  if (Buffer.isBuffer(value)) return value.toString();
  if (isRedisData(value)) return value;
  if (!Array.isArray(value)) throw new Error('Unexpected Redis reply');

  const items: Array<boolean | number | string> = [];
  for (const item of value) {
    if (item === null || item === undefined) {
      items.push(false);
      continue;
    }
    if (Buffer.isBuffer(item)) {
      items.push(item.toString());
      continue;
    }
    if (!isRedisData(item)) throw new Error('Unexpected Redis reply');
    items.push(item);
  }
  return items;
}

async function sendRedisCommand(
  redis: RateLimitRedis,
  args: readonly string[],
): Promise<RedisReply> {
  return toRedisReply(await redis.sendCommand(args));
}

let redisRateLimitErrors = 0;

/** How many rate-limit Redis commands have failed in this process. */
export function rateLimitRedisErrorCount(): number {
  return redisRateLimitErrors;
}

function noteRedisRateLimitError(error: unknown): void {
  redisRateLimitErrors += 1;
  const detail = error instanceof Error ? error.message : 'unknown';
  rateLimitLogger.warn(`redis error #${redisRateLimitErrors}: ${detail}`);
}

/**
 * Redis first. A store error uses the in-process counter so a write is still
 * limited. The memory counter does not survive a restart and is not shared
 * across API replicas.
 */

type FallbackMirror = {
  hits: number;
  resetTime: Date;
  /** True after a Redis error, until this key's window ends. */
  degraded: boolean;
};

class RedisMemoryFallbackStore implements Store {
  readonly localKeys = false;
  readonly prefix: string;
  /**
   * Last count seen for a key. When Redis fails, the in-process counter
   * continues from this count instead of starting at zero, and later Redis
   * answers are not allowed to drop below the in-process count while the
   * window is still open. Otherwise a Redis timeout in the middle of a
   * window splits one counter across two stores and the limit is missed.
   */
  private readonly mirror = new Map<string, FallbackMirror>();

  constructor(
    private readonly redisStore: RedisStore,
    private readonly memoryStore: CappedMemoryStore,
    prefix: string,
  ) {
    this.prefix = prefix;
  }

  init(options: Parameters<NonNullable<Store['init']>>[0]): void {
    this.redisStore.init(options);
    this.memoryStore.init(options);
  }

  async get(key: string) {
    try {
      return await this.redisStore.get(key);
    } catch (error) {
      noteRedisRateLimitError(error);
      return this.memoryStore.get(key);
    }
  }

  async increment(key: string) {
    return (await this.incrementWithStatus(key)).result;
  }

  /**
   * Same as increment, but says whether Redis failed and the in-process
   * counter answered. Callers that guard an outbound call use it to refuse
   * instead of trusting a per-replica counter.
   */
  async incrementWithStatus(key: string) {
    try {
      const result = await this.redisStore.increment(key);
      return { result: await this.reconcileRedisHit(key, result), degraded: false };
    } catch (error) {
      noteRedisRateLimitError(error);
      return { result: await this.incrementFallback(key), degraded: true };
    }
  }

  private remember(key: string, hits: number, resetTime: Date, degraded: boolean): void {
    if (this.mirror.size >= MEMORY_FALLBACK_MAX_ENTRIES && !this.mirror.has(key)) {
      const now = Date.now();
      for (const [stored, entry] of this.mirror) {
        if (entry.resetTime.getTime() <= now) this.mirror.delete(stored);
      }
      if (this.mirror.size >= MEMORY_FALLBACK_MAX_ENTRIES) return;
    }
    this.mirror.set(key, { hits, resetTime, degraded });
  }

  private liveMirror(key: string): FallbackMirror | undefined {
    const entry = this.mirror.get(key);
    if (!entry) return undefined;
    if (entry.resetTime.getTime() <= Date.now()) {
      this.mirror.delete(key);
      return undefined;
    }
    return entry;
  }

  /** Put the in-process counter at hits so the next increment returns hits + 1. */
  private seedMemory(key: string, hits: number, resetTime: Date): void {
    const client = this.memoryStore.current.get(key) ?? this.memoryStore.previous.get(key);
    if (client && client.resetTime.getTime() > Date.now()) {
      if (client.totalHits < hits) client.totalHits = hits;
      return;
    }
    this.memoryStore.current.set(key, { totalHits: hits, resetTime });
  }

  private async incrementFallback(key: string): Promise<ClientRateLimitInfo> {
    const previous = this.liveMirror(key);
    if (previous) this.seedMemory(key, previous.hits, previous.resetTime);
    const result = await this.memoryStore.increment(key);
    const resetTime = result.resetTime ?? new Date(Date.now() + 60_000);
    this.remember(key, result.totalHits, resetTime, true);
    return result;
  }

  private async reconcileRedisHit(
    key: string,
    result: ClientRateLimitInfo,
  ): Promise<ClientRateLimitInfo> {
    const previous = this.liveMirror(key);
    const resetTime = result.resetTime ?? new Date(Date.now() + 60_000);
    if (!previous?.degraded) {
      this.remember(key, result.totalHits, resetTime, false);
      return result;
    }
    // Redis answered again, but it may have missed the hits counted in process.
    await this.memoryStore.increment(key);
    const memory = await this.memoryStore.get(key);
    if (memory && memory.totalHits > result.totalHits) {
      const memoryReset = memory.resetTime ?? previous.resetTime;
      this.remember(key, memory.totalHits, memoryReset, true);
      return { totalHits: memory.totalHits, resetTime: memoryReset };
    }
    this.remember(key, result.totalHits, resetTime, false);
    return result;
  }

  async decrement(key: string): Promise<void> {
    try {
      await this.redisStore.decrement(key);
    } catch (error) {
      noteRedisRateLimitError(error);
      await this.memoryStore.decrement(key);
    }
  }

  async resetKey(key: string): Promise<void> {
    this.mirror.delete(key);
    await this.memoryStore.resetKey(key);
    try {
      await this.redisStore.resetKey(key);
    } catch (error) {
      noteRedisRateLimitError(error);
    }
  }

  shutdown(): void {
    // RedisStore does not own the shared client and has no shutdown hook.
    // MemoryStore's window timer is the one that would leak.
    this.memoryStore.shutdown();
  }
}

function createRedisStore(redis: RateLimitRedis, prefix: string): RedisMemoryFallbackStore {
  const redisStore = new RedisStore({
    prefix,
    sendCommand: (...command: string[]) => sendRedisCommand(redis, command),
  });
  // SCRIPT LOAD starts in the constructor. A rejected promise with no handler
  // crashes Node, which would take the API down whenever Redis is down.
  void redisStore.incrementScriptSha.catch(() => undefined);
  void redisStore.getScriptSha.catch(() => undefined);
  return new RedisMemoryFallbackStore(redisStore, new CappedMemoryStore(), prefix);
}

/**
 * MemoryStore already drops untouched keys after two windows. This cap
 * refuses a new key once the live maps are full, so a client rotating keys
 * cannot grow the process without bound. Existing keys still increment.
 * Evicting an old key would let that rotation skip a counter that is still
 * inside the window.
 */
export class CappedMemoryStore extends MemoryStore {
  constructor(private readonly maxEntries: number = MEMORY_FALLBACK_MAX_ENTRIES) {
    super();
  }

  override async increment(key: string) {
    const known = this.current.has(key) || this.previous.has(key);
    if (!known && this.current.size + this.previous.size >= this.maxEntries) {
      return {
        totalHits: Number.MAX_SAFE_INTEGER,
        resetTime: new Date(Date.now() + this.windowMs),
      };
    }
    return super.increment(key);
  }
}

/** trim + lowercase. Email and username keys share this form. */
export function normalizeAuthAccount(value: string): string {
  return value.trim().toLowerCase();
}

/** Startup fails when this is empty. The raw secret is not the HMAC key. */
export function authAccountKeySecret(): string {
  const secret = process.env.JWT_SECRET?.trim() ?? '';
  if (!secret) {
    throw new Error('JWT_SECRET is required to derive auth account rate-limit keys');
  }
  return secret;
}

function authAccountHmacKey(): Buffer {
  return createHmac('sha256', authAccountKeySecret()).update(AUTH_ACCOUNT_KEY_LABEL).digest();
}

/**
 * HMAC-SHA256 of the normalized account under a key derived from JWT_SECRET.
 * The Redis key and logs store only this digest.
 */
export function authAccountKey(account: string): string {
  const normalized = normalizeAuthAccount(account);
  return createHmac('sha256', authAccountHmacKey()).update(normalized).digest('hex');
}

/**
 * Raw input for one procedure, matching this server's tRPC setup.
 * `initTRPC` has no transformer, so deserialize is the identity: a non-batch
 * body is the input, and a batch body contributes `body[index]` only.
 * A `json` property is an ordinary field. Zod strips it; it is not an envelope.
 */
export function trpcProcedureInput(body: unknown, index: number, batched: boolean): unknown {
  if (!batched) return body;
  const record = asRecord(body);
  if (!record || !Object.prototype.hasOwnProperty.call(record, String(index))) return undefined;
  return record[String(index)];
}

/**
 * Account the login mutation will actually check.
 * Uses the same `loginInput` schema as `auth.login`. A failed parse is the
 * same rejection tRPC returns before the handler, so there is no password
 * check to count. A successful parse uses the trimmed identifier zod keeps,
 * not a sibling `json` object.
 */
export function readAuthAccount(
  req: TrpcCallRequest & {
    body?: unknown;
  },
): string | undefined {
  const parsed = parseTrpcProcedures(req);
  if (!parsed.ok) return undefined;
  const loginIndex = parsed.procedures.indexOf('auth.login');
  if (loginIndex >= 0) {
    const login = loginInput.safeParse(trpcProcedureInput(req.body, loginIndex, parsed.batch));
    if (login.success) {
      const normalized = normalizeAuthAccount(login.data.identifier);
      if (normalized.length > 0) return normalized;
    }
  }
  const resetIndex = parsed.procedures.indexOf('auth.requestPasswordReset');
  if (resetIndex < 0) return undefined;
  const reset = requestPasswordResetInput.safeParse(
    trpcProcedureInput(req.body, resetIndex, parsed.batch),
  );
  if (!reset.success) return undefined;
  return reset.data.email;
}

export const CLEAR_LOGIN_ACCOUNT_LIMIT = 'clearLoginAccountLimit';

export type ClearLoginAccountLimit = (identifier: string) => Promise<void>;

type RateLimitWindow = RateLimitOverrideConfig;

/**
 * Limits that guard a call to a third party. When Redis is down they refuse
 * the call (fail closed) instead of counting in process, because a per-replica
 * counter does not bound what reaches the third party.
 */
export const FAIL_CLOSED_RATE_LIMIT_NAMES: ReadonlySet<WriteRateLimitName> = new Set([
  'miniappVisit',
]);

/** Retry-After sent when a fail-closed limit refuses because Redis is down. */
export const STORE_DOWN_RETRY_AFTER_SECONDS = 30;

export const WRITE_RATE_LIMIT_NAMES: readonly WriteRateLimitName[] = [
  'commentCreate',
  'forumTopicCreate',
  'forumReplyCreate',
  'listingPublish',
  'reportCreate',
  'collectionUpsert',
  'uploadCreatePresignedPut',
  'miniappVisit',
];

/** Per-user quota of each write (CH-227 §1). One count per tRPC call. */
export const userRateLimitConfigs: Record<WriteRateLimitName, RateLimitWindow> = {
  commentCreate: { windowMs: 60 * 60_000, limit: 30 },
  forumTopicCreate: { windowMs: 60 * 60_000, limit: 5 },
  forumReplyCreate: { windowMs: 60 * 60_000, limit: 30 },
  listingPublish: { windowMs: 60 * 60_000, limit: 10 },
  reportCreate: { windowMs: 60 * 60_000, limit: 20 },
  collectionUpsert: { windowMs: 60_000, limit: 60 },
  uploadCreatePresignedPut: { windowMs: 60_000, limit: 10 },
  // Each counted call can become one jscode2session request to WeChat, so
  // this is the quota that protects the WeChat app (CH-249 §限流).
  miniappVisit: { windowMs: 60 * 60_000, limit: 10 },
};

/**
 * IP fallback = user quota x 10 (CH-227 §2 27-C): ten active users behind one
 * NAT can each use their own quota before the shared IP is throttled.
 */
export const IP_FALLBACK_MULTIPLIER = 10;

function ipFallback(name: WriteRateLimitName, needle: string): RateLimitConfig {
  const user = userRateLimitConfigs[name];
  return {
    windowMs: user.windowMs,
    limit: user.limit * IP_FALLBACK_MULTIPLIER,
    skip: urlDoesNotInclude(needle),
  };
}

/** Express (IP) limiters, mounted on /trpc before auth. */
export const productionRateLimitConfigs: Record<RateLimitName, RateLimitConfig> = {
  authMutation: {
    windowMs: 60_000,
    limit: 10,
    skip: (req) => {
      const parsed = parseTrpcProcedures(req);
      if (!parsed.ok) return true;
      return !parsed.procedures.some((name) => AUTH_WRITE_PROCEDURES.has(name));
    },
  },
  commentCreate: ipFallback('commentCreate', 'comments.create'),
  forumTopicCreate: ipFallback('forumTopicCreate', 'forum.topics.create'),
  forumReplyCreate: ipFallback('forumReplyCreate', 'forum.replies.create'),
  listingPublish: ipFallback('listingPublish', 'listings.publish'),
  reportCreate: ipFallback('reportCreate', 'reports.create'),
  collectionUpsert: ipFallback('collectionUpsert', 'collection.upsert'),
  uploadCreatePresignedPut: ipFallback('uploadCreatePresignedPut', 'uploads.createPresignedPut'),
  miniappVisit: ipFallback('miniappVisit', 'contentSecurity.recordMiniappVisit'),
};

export function createRateLimiters(
  redis: RateLimitRedis,
  overrides: RateLimitOverrides = {},
  keyPrefix: string = defaultRateLimitPrefix(),
): MountedRateLimiter[] {
  return (Object.entries(productionRateLimitConfigs) as [RateLimitName, RateLimitConfig][]).map(
    ([name, config]) => {
      const resolved = { ...config, ...overrides[name] };
      return {
        path: '/trpc',
        middleware: rateLimit({
          windowMs: resolved.windowMs,
          limit: resolved.limit,
          standardHeaders: 'draft-7',
          legacyHeaders: false,
          keyGenerator: ipKey,
          skip: resolved.skip,
          handler: trpcRateLimitHandler('ip', name),
          // The fallback store swallows Redis errors. If it still throws, fail
          // the request instead of letting the write through.
          passOnStoreError: false,
          logger: redisStoreLogger,
          store: createRedisStore(redis, rateLimitStorePrefix(name, keyPrefix)),
        }),
      };
    },
  );
}

export type AuthAccountLimiter = {
  middleware: RequestHandler;
  clear: ClearLoginAccountLimit;
};

/**
 * Same window and limit as the login IP limiter, including test overrides.
 * The key is only the account hash, so a new client IP does not reset it.
 */
export function createAuthAccountLimiter(
  redis: RateLimitRedis,
  overrides: RateLimitOverrides = {},
  keyPrefix: string = defaultRateLimitPrefix(),
): AuthAccountLimiter {
  authAccountKeySecret();
  const config = productionRateLimitConfigs.authMutation;
  const windowMs = overrides.authMutation?.windowMs ?? config.windowMs;
  const limit = overrides.authMutation?.limit ?? config.limit;
  const store = createRedisStore(redis, `${keyPrefix}authAccount:`);
  const middleware = rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    // Must not read req.ip. express-rate-limit rejects a key generator that
    // touches the IP without ipKeyGenerator, and this bucket is not per IP.
    keyGenerator: (req) => authAccountKey(readAuthAccount(req) ?? ''),
    skip: (req) => readAuthAccount(req) === undefined,
    handler: trpcRateLimitHandler('account', 'authMutation'),
    passOnStoreError: false,
    logger: redisStoreLogger,
    store,
  });
  const clear: ClearLoginAccountLimit = async (identifier) => {
    const normalized = normalizeAuthAccount(identifier);
    if (!normalized) return;
    await store.resetKey(authAccountKey(normalized));
  };
  return { middleware, clear };
}

/** Redis key prefix of the per-user layer: `<base>user:<name>:`, then the userId. */
export function userRateLimitStorePrefix(name: WriteRateLimitName, base: string): string {
  return `${base}user:${name}:`;
}

export type UserRateLimitVerdict =
  | { limited: false; totalHits: number; limit: number }
  | {
      limited: true;
      totalHits: number;
      limit: number;
      /** Whole seconds until this user's window resets (CH-228 228-A). */
      retryAfterSeconds: number;
    };

/**
 * Seconds until `resetTime`, rounded up, never below 1 (CH-228 228-A). A
 * reset that is due or already past still tells the client to wait a second.
 */
export function retryAfterSeconds({ resetTime, now }: { resetTime: Date; now: number }): number {
  return Math.max(1, Math.ceil((resetTime.getTime() - now) / 1000));
}

/** Counts one tRPC call for one signed-in user. Carried on the tRPC context. */
export type UserRateLimiter = {
  hit(name: WriteRateLimitName, userId: string): Promise<UserRateLimitVerdict>;
};

/**
 * Store.init takes the full express-rate-limit Options, which only
 * `rateLimit()` builds. The returned middleware is never mounted: it is
 * created so the store gets the same init (window, memory sweep timer) as the
 * IP layer. The user layer then calls `store.increment` itself.
 */
function initStore(store: Store, window: RateLimitWindow): void {
  rateLimit({
    windowMs: window.windowMs,
    limit: window.limit,
    passOnStoreError: false,
    store,
  });
}

/**
 * Per-user layer of the write procedures (CH-227 27-B). Same Redis store and memory
 * fallback as the IP layer: replicas share one counter, and a Redis error
 * counts in process instead of letting the call through. A key lives for one
 * fixed window (PX windowMs set on the first hit).
 */
export function createUserRateLimiter(
  redis: RateLimitRedis,
  overrides: RateLimitOverrides = {},
  keyPrefix: string = defaultRateLimitPrefix(),
): UserRateLimiter {
  const limiters = new Map<
    WriteRateLimitName,
    { window: RateLimitWindow; store: RedisMemoryFallbackStore }
  >();
  for (const name of WRITE_RATE_LIMIT_NAMES) {
    const window = { ...userRateLimitConfigs[name], ...overrides[name] };
    const store = createRedisStore(redis, userRateLimitStorePrefix(name, keyPrefix));
    initStore(store, window);
    limiters.set(name, { window, store });
  }

  function verdictFor(
    window: RateLimitWindow,
    hit: { totalHits: number; resetTime?: Date | undefined },
  ): UserRateLimitVerdict {
    const limit = window.limit;
    if (hit.totalHits <= limit) return { limited: false, totalHits: hit.totalHits, limit };
    const now = Date.now();
    // Both stores return resetTime; a missing one means a full window is left.
    const reset = hit.resetTime ?? new Date(now + window.windowMs);
    return {
      limited: true,
      totalHits: hit.totalHits,
      limit,
      retryAfterSeconds: retryAfterSeconds({ resetTime: reset, now }),
    };
  }

  return {
    async hit(name, userId) {
      const limiter = limiters.get(name);
      if (!limiter) throw new Error(`unknown user rate limit ${name}`);
      if (FAIL_CLOSED_RATE_LIMIT_NAMES.has(name)) {
        const { result, degraded } = await limiter.store.incrementWithStatus(userId);
        if (degraded) {
          return {
            limited: true,
            totalHits: result.totalHits,
            limit: limiter.window.limit,
            retryAfterSeconds: STORE_DOWN_RETRY_AFTER_SECONDS,
          };
        }
        return verdictFor(limiter.window, result);
      }
      return verdictFor(limiter.window, await limiter.store.increment(userId));
    },
  };
}
