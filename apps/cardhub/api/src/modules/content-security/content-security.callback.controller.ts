import { createHash, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Logger,
  NotFoundException,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { TRPCError } from '@trpc/server';
import type { Request } from 'express';
import { z } from 'zod';
import { readContentSecurityEnv, type ContentSecurityEnv } from '../../config/content-security-env';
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
  | 'header_not_allowed'
  | 'bad_header_token';

export type CallbackAuth =
  | { ok: true; via: 'signature' | 'header' }
  | { ok: false; reason: CallbackAuthFailure };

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

function signatureMatches(token: string, query: unknown): boolean {
  const parsed = signatureQuerySchema.safeParse(query);
  if (!parsed.success) return false;
  const expected = wechatSignature({
    token,
    timestamp: parsed.data.timestamp,
    nonce: parsed.data.nonce,
  });
  return sameSecret(expected, parsed.data.signature.toLowerCase());
}

/**
 * Signature first: WeChat sends `signature`, `timestamp` and `nonce` as
 * query parameters and no custom header. An empty token authorizes nothing.
 */
export function authorizeCallback(args: {
  env: CallbackAuthEnv;
  query: unknown;
  headerToken: string | undefined;
}): CallbackAuth {
  const token = args.env.callbackToken;
  if (!token) return { ok: false, reason: 'token_unset' };
  if (hasSignatureParams(args.query)) {
    return signatureMatches(token, args.query)
      ? { ok: true, via: 'signature' }
      : { ok: false, reason: 'bad_signature' };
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

  constructor(private readonly contentSecurity: ContentSecurityService) {}

  /** WeChat's server URL verification: echo `echostr` for a correct signature. */
  @Get('media-check')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  handshake(@Query() query: unknown, @Req() req: Request): string {
    const env = readContentSecurityEnv();
    const auth = authorizeCallback({ env, query, headerToken: undefined });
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
    const auth = authorizeCallback({ env, query, headerToken });
    if (!auth.ok) this.reject({ req, reason: auth.reason });
    const parsed = callbackBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException();
    }
    const { trace_id: traceId, errcode, result } = parsed.data;
    if ((errcode ?? 0) !== 0 || !result) {
      this.contentSecurity.reportMediaResultFailure({ traceId, errcode: errcode ?? null });
      return { ok: true };
    }
    try {
      await this.contentSecurity.handleMediaCallback({ traceId, suggest: result.suggest });
    } catch (error) {
      if (error instanceof TRPCError && error.code === 'NOT_FOUND') {
        throw new NotFoundException();
      }
      throw error;
    }
    return { ok: true };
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
