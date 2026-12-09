import { createHash, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { TRPCError } from '@trpc/server';
import type { Request } from 'express';
import type Redis from 'ioredis';
import { z } from 'zod';
import { readContentSecurityEnv, type ContentSecurityEnv } from '../../config/content-security-env';
import { REDIS_CLIENT } from '../redis/redis.service';
import { ContentSecurityService } from './content-security.service';

/**
 * WeChat media-check push (`wxa_media_check`), plaintext mode, JSON format.
 * Only `trace_id` and the overall result are read. `errcode` other than 0
 * means the result is not valid (e.g. -1008 media download failed).
 */
const callbackBodySchema = z.object({
  trace_id: z.string().min(1).max(128),
  errcode: z.number().optional(),
  result: z
    .object({
      suggest: z.enum(['pass', 'review', 'risky']),
    })
    .optional(),
});

const signatureQuerySchema = z.object({
  signature: z.string().min(1).max(128),
  timestamp: z.string().min(1).max(32),
  nonce: z.string().min(1).max(64),
});

const handshakeQuerySchema = signatureQuerySchema.extend({
  echostr: z.string().min(1).max(512),
});

export type CallbackAuthFailure =
  | 'token_unset'
  | 'missing_signature'
  | 'bad_signature'
  | 'stale_timestamp'
  | 'header_not_allowed'
  | 'bad_header_token';

export type CallbackAuth =
  | { ok: true; via: 'signature'; replayKey: string }
  | { ok: true; via: 'header' }
  | { ok: false; reason: CallbackAuthFailure };

/** A signed request older or newer than this is refused (CH-254 review). */
export const CALLBACK_MAX_SKEW_SECONDS = 300;

/** How long a processed signed request is remembered; covers the whole skew window. */
export const CALLBACK_REPLAY_TTL_SECONDS = 600;

const CALLBACK_REPLAY_PREFIX = 'cardhub:wxcb:v1:';

type SignedQuery = z.infer<typeof signatureQuerySchema>;

/** Redis key for one signed request. The signature is lowercased first. */
export function callbackReplayKey(query: SignedQuery): string {
  const digest = createHash('sha1')
    .update(query.signature.toLowerCase() + query.timestamp + query.nonce)
    .digest('hex');
  return CALLBACK_REPLAY_PREFIX + digest;
}

function timestampFresh(timestamp: string, nowMs: number): boolean {
  if (!/^[0-9]{1,12}$/.test(timestamp)) return false;
  return Math.abs(nowMs / 1000 - Number(timestamp)) <= CALLBACK_MAX_SKEW_SECONDS;
}

type CallbackAuthEnv = Pick<ContentSecurityEnv, 'callbackToken' | 'nodeEnv' | 'envName'>;

/** WeChat message-push signature: sha1 of token, timestamp, nonce sorted and joined. */
export function wechatSignature(args: { token: string; timestamp: string; nonce: string }): string {
  return createHash('sha1')
    .update([args.token, args.timestamp, args.nonce].sort().join(''))
    .digest('hex');
}

function sameSecret(expected: string, provided: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The header path is for dev and staging tests; a production config refuses it. */
function headerTokenAllowed(env: CallbackAuthEnv): boolean {
  return env.nodeEnv !== 'production' || env.envName === 'staging';
}

function hasSignatureParams(query: unknown): boolean {
  if (typeof query !== 'object' || query === null) return false;
  return 'signature' in query || 'timestamp' in query || 'nonce' in query;
}

function authorizeSignature(args: { token: string; query: unknown; nowMs: number }): CallbackAuth {
  const parsed = signatureQuerySchema.safeParse(args.query);
  if (!parsed.success) return { ok: false, reason: 'bad_signature' };
  const expected = wechatSignature({
    token: args.token,
    timestamp: parsed.data.timestamp,
    nonce: parsed.data.nonce,
  });
  if (!sameSecret(expected, parsed.data.signature.toLowerCase())) {
    return { ok: false, reason: 'bad_signature' };
  }
  if (!timestampFresh(parsed.data.timestamp, args.nowMs)) {
    return { ok: false, reason: 'stale_timestamp' };
  }
  return { ok: true, via: 'signature', replayKey: callbackReplayKey(parsed.data) };
}

/**
 * Signature first: WeChat sends `signature`, `timestamp` and `nonce` as
 * query parameters and no custom header. An empty token authorizes nothing.
 * A signed timestamp more than 300 s from `nowMs` is refused.
 */
export function authorizeCallback(args: {
  env: CallbackAuthEnv;
  query: unknown;
  nowMs: number;
  headerToken: string | undefined;
}): CallbackAuth {
  const token = args.env.callbackToken;
  if (!token) return { ok: false, reason: 'token_unset' };
  if (hasSignatureParams(args.query)) {
    return authorizeSignature({ token, query: args.query, nowMs: args.nowMs });
  }
  if (args.headerToken === undefined || args.headerToken === '') {
    return { ok: false, reason: 'missing_signature' };
  }
  if (!headerTokenAllowed(args.env)) return { ok: false, reason: 'header_not_allowed' };
  return sameSecret(token, args.headerToken)
    ? { ok: true, via: 'header' }
    : { ok: false, reason: 'bad_header_token' };
}

@SkipThrottle()
@Controller('internal/wechat')
export class ContentSecurityCallbackController {
  private readonly logger = new Logger(ContentSecurityCallbackController.name);

  constructor(
    private readonly contentSecurity: ContentSecurityService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /** WeChat's server URL verification: echo `echostr` for a correct signature. */
  @Get('media-check')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  handshake(@Query() query: unknown, @Req() req: Request): string {
    const env = readContentSecurityEnv();
    const auth = authorizeCallback({ env, query, nowMs: Date.now(), headerToken: undefined });
    const parsed = handshakeQuerySchema.safeParse(query);
    if (!auth.ok || auth.via !== 'signature' || !parsed.success) {
      this.reject({ req, reason: auth.ok ? 'missing_signature' : auth.reason });
    }
    return parsed.data.echostr;
  }

  @Post('media-check')
  @HttpCode(200)
  async mediaCheck(
    @Body() body: unknown,
    @Query() query: unknown,
    @Headers('x-callback-token') headerToken: string | undefined,
    @Req() req: Request,
  ) {
    const env = readContentSecurityEnv();
    const auth = authorizeCallback({ env, query, nowMs: Date.now(), headerToken });
    if (!auth.ok) this.reject({ req, reason: auth.reason });
    const parsed = callbackBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException();
    }
    // Only signed requests carry a nonce. The header path is dev/staging only.
    const replayKey = auth.via === 'signature' ? auth.replayKey : null;
    // Claim before processing: SET NX is atomic, so two requests that share
    // one signature (with different bodies) cannot both run. A failure below
    // releases the claim so WeChat's retry is processed.
    if (replayKey && !(await this.claim(replayKey))) return { ok: true };
    const { trace_id: traceId, errcode, result } = parsed.data;
    try {
      if ((errcode ?? 0) !== 0 || !result) {
        await this.contentSecurity.reportMediaResultFailure({ traceId, errcode: errcode ?? null });
      } else {
        await this.contentSecurity.handleMediaCallback({ traceId, suggest: result.suggest });
      }
    } catch (error) {
      if (replayKey) await this.release(replayKey);
      if (error instanceof TRPCError && error.code === 'NOT_FOUND') {
        throw new NotFoundException();
      }
      throw error;
    }
    return { ok: true };
  }

  /**
   * True when this request now owns the key. Fails closed: without Redis a
   * replay cannot be told apart, so answer 503 before processing anything.
   */
  private async claim(key: string): Promise<boolean> {
    try {
      const claimed = await this.redis.set(
        key,
        'processing',
        'EX',
        CALLBACK_REPLAY_TTL_SECONDS,
        'NX',
      );
      return claimed === 'OK';
    } catch {
      throw this.redisUnavailable('claim');
    }
  }

  /** Best effort: if Redis fails here the key expires after 600 s on its own. */
  private async release(key: string): Promise<void> {
    try {
      await this.redis.del(key);
    } catch {
      this.logger.warn(
        `wechat callback claim not released ${JSON.stringify({
          event: 'wechat_callback_claim_not_released',
        })}`,
      );
    }
  }

  private redisUnavailable(op: 'claim'): ServiceUnavailableException {
    this.logger.warn(
      `wechat callback replay store unavailable ${JSON.stringify({
        event: 'wechat_callback_replay_store_unavailable',
        op,
      })}`,
    );
    return new ServiceUnavailableException();
  }

  /** One log line per rejected callback: source IP and reason, never the body. */
  private reject(args: { req: Request; reason: CallbackAuthFailure }): never {
    this.logger.warn(
      `wechat callback rejected ${JSON.stringify({
        event: 'wechat_callback_rejected',
        reason: args.reason,
        ip: args.req.ip ?? '',
      })}`,
    );
    throw new UnauthorizedException();
  }
}
