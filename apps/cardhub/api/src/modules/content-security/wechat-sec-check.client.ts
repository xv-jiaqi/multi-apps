import { z } from 'zod';

export const MSG_SEC_CHECK_SCENES = [1, 2, 3, 4] as const;
export type MsgSecCheckScene = (typeof MSG_SEC_CHECK_SCENES)[number];

export type WechatSuggest = 'pass' | 'review' | 'risky';

/** Why a WeChat call produced no usable answer. Logged and reported, never shown to users. */
export type WechatCallFailureReason = 'timeout' | 'http' | 'malformed' | 'errcode';

export type WechatCallFailure = {
  ok: false;
  reason: WechatCallFailureReason;
  errcode: number | null;
};

export type MsgSecCheckResult = { ok: true; suggest: WechatSuggest } | WechatCallFailure;
export type MediaCheckSubmitResult = { ok: true; traceId: string } | WechatCallFailure;

export interface WechatSecCheckClient {
  msgSecCheck(input: {
    openid: string;
    scene: MsgSecCheckScene;
    content: string;
    /** Aborts the token fetch and the check; an abort reads as `timeout`. */
    signal?: AbortSignal;
  }): Promise<MsgSecCheckResult>;
  mediaCheckAsync(input: {
    openid: string;
    scene: MsgSecCheckScene;
    mediaUrl: string;
    mediaType: 1 | 2;
    /** Aborts the token fetch and the submit; an abort reads as `timeout`. */
    signal?: AbortSignal;
  }): Promise<MediaCheckSubmitResult>;
}

/**
 * access_token errcodes that mean "fetch a new token": 40001 invalid
 * credential, 40014 invalid access_token, 42001 access_token expired.
 */
const TOKEN_REJECTED_ERRCODES: ReadonlySet<number> = new Set([40001, 40014, 42001]);

const REQUEST_TIMEOUT_MS = 10_000;

const errcodeSchema = z.object({ errcode: z.number().optional() });

type JsonOutcome = { ok: true; payload: unknown } | WechatCallFailure;

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError')
  );
}

function errcodeOf(payload: unknown): number {
  const parsed = errcodeSchema.safeParse(payload);
  return parsed.success ? (parsed.data.errcode ?? 0) : 0;
}

const tokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  expires_in: z.number().optional(),
  errcode: z.number().optional(),
  errmsg: z.string().optional(),
});

const suggestSchema = z.enum(['pass', 'review', 'risky']);

const msgSecCheckResponseSchema = z.object({
  errcode: z.number().optional(),
  errmsg: z.string().optional(),
  result: z.object({ suggest: suggestSchema }).optional(),
});

const mediaCheckResponseSchema = z.object({
  errcode: z.number().optional(),
  errmsg: z.string().optional(),
  trace_id: z.string().min(1).optional(),
});

const code2SessionResponseSchema = z.object({
  openid: z.string().min(1).optional(),
  session_key: z.string().optional(),
  unionid: z.string().optional(),
  errcode: z.number().optional(),
  errmsg: z.string().optional(),
});

export type Code2SessionFailureReason = 'invalid' | 'timeout' | 'http';

export type Code2SessionResult =
  | { ok: true; openid: string }
  | { ok: false; errcode: number | null; reason: Code2SessionFailureReason };

interface TokenCache {
  accessToken: string;
  expiresAtMs: number;
}

export class WechatApiSecCheckClient implements WechatSecCheckClient {
  private token: TokenCache | null = null;

  constructor(
    private readonly options: {
      appId: string;
      appSecret: string;
      fetchImpl?: typeof fetch;
      now?: () => number;
    },
  ) {}

  async msgSecCheck(input: {
    openid: string;
    scene: MsgSecCheckScene;
    content: string;
    signal?: AbortSignal;
  }): Promise<MsgSecCheckResult> {
    const posted = await this.postWithToken({
      path: '/wxa/msg_sec_check',
      body: { openid: input.openid, scene: input.scene, version: 2, content: input.content },
      signal: input.signal,
    });
    if (!posted.ok) return posted;
    const parsed = msgSecCheckResponseSchema.safeParse(posted.payload);
    if (!parsed.success) return { ok: false, reason: 'malformed', errcode: null };
    const errcode = parsed.data.errcode ?? 0;
    if (errcode !== 0) return { ok: false, reason: 'errcode', errcode };
    if (!parsed.data.result) return { ok: false, reason: 'malformed', errcode: null };
    return { ok: true, suggest: parsed.data.result.suggest };
  }

  async mediaCheckAsync(input: {
    openid: string;
    scene: MsgSecCheckScene;
    mediaUrl: string;
    mediaType: 1 | 2;
    signal?: AbortSignal;
  }): Promise<MediaCheckSubmitResult> {
    const posted = await this.postWithToken({
      path: '/wxa/media_check_async',
      signal: input.signal,
      body: {
        openid: input.openid,
        scene: input.scene,
        version: 2,
        media_url: input.mediaUrl,
        media_type: input.mediaType,
      },
    });
    if (!posted.ok) return posted;
    const parsed = mediaCheckResponseSchema.safeParse(posted.payload);
    if (!parsed.success) return { ok: false, reason: 'malformed', errcode: null };
    const errcode = parsed.data.errcode ?? 0;
    if (errcode !== 0) return { ok: false, reason: 'errcode', errcode };
    if (!parsed.data.trace_id) return { ok: false, reason: 'malformed', errcode: null };
    return { ok: true, traceId: parsed.data.trace_id };
  }

  /**
   * POST with the cached access_token. A token-rejected errcode drops the
   * cache and retries once with a fresh token; the second answer is final.
   */
  private async postWithToken(args: {
    path: string;
    body: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<JsonOutcome> {
    let outcome: JsonOutcome = { ok: false, reason: 'http', errcode: null };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.accessToken(args.signal);
      if (!token.ok) return token;
      outcome = await this.fetchJson({
        url: `https://api.weixin.qq.com${args.path}?access_token=${encodeURIComponent(token.accessToken)}`,
        init: {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(args.body),
        },
        signal: args.signal,
      });
      if (!outcome.ok || !TOKEN_REJECTED_ERRCODES.has(errcodeOf(outcome.payload))) {
        return outcome;
      }
      this.token = null;
    }
    return outcome;
  }

  /**
   * Exchange a one-time `wx.login` code for openid. `session_key` is read
   * from the payload only to drop it; it is never returned or retained.
   * Callers must not retry the same code.
   */
  async code2Session(input: { code: string }): Promise<Code2SessionResult> {
    const url =
      'https://api.weixin.qq.com/sns/jscode2session' +
      `?appid=${encodeURIComponent(this.options.appId)}` +
      `&secret=${encodeURIComponent(this.options.appSecret)}` +
      `&js_code=${encodeURIComponent(input.code)}` +
      '&grant_type=authorization_code';
    let payload: unknown;
    try {
      payload = await this.getJson(url);
    } catch (error) {
      const timedOut =
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError');
      return { ok: false, errcode: null, reason: timedOut ? 'timeout' : 'http' };
    }
    const parsed = code2SessionResponseSchema.safeParse(payload);
    if (!parsed.success) return { ok: false, errcode: null, reason: 'invalid' };
    if ((parsed.data.errcode ?? 0) !== 0 || !parsed.data.openid) {
      return { ok: false, errcode: parsed.data.errcode ?? null, reason: 'invalid' };
    }
    return { ok: true, openid: parsed.data.openid };
  }

  private async accessToken(
    signal: AbortSignal | undefined,
  ): Promise<{ ok: true; accessToken: string } | WechatCallFailure> {
    const now = (this.options.now ?? Date.now)();
    if (this.token && this.token.expiresAtMs > now) {
      return { ok: true, accessToken: this.token.accessToken };
    }
    const fetched = await this.fetchJson({
      url:
        'https://api.weixin.qq.com/cgi-bin/token' +
        `?grant_type=client_credential&appid=${encodeURIComponent(this.options.appId)}` +
        `&secret=${encodeURIComponent(this.options.appSecret)}`,
      init: { method: 'GET' },
      signal,
    });
    if (!fetched.ok) return fetched;
    const parsed = tokenResponseSchema.safeParse(fetched.payload);
    if (!parsed.success) return { ok: false, reason: 'malformed', errcode: null };
    if (!parsed.data.access_token) {
      const errcode = parsed.data.errcode ?? null;
      return errcode === null
        ? { ok: false, reason: 'malformed', errcode: null }
        : { ok: false, reason: 'errcode', errcode };
    }
    const expiresInMs = Math.max((parsed.data.expires_in ?? 7200) - 300, 60) * 1000;
    this.token = { accessToken: parsed.data.access_token, expiresAtMs: now + expiresInMs };
    return { ok: true, accessToken: parsed.data.access_token };
  }

  /** One HTTP round trip. Never throws: every failure is classified. */
  private async fetchJson(args: {
    url: string;
    init: RequestInit;
    signal: AbortSignal | undefined;
  }): Promise<JsonOutcome> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = args.signal ? AbortSignal.any([args.signal, timeout]) : timeout;
    try {
      const response = await this.fetchFn(args.url, { ...args.init, signal });
      if (!response.ok) return { ok: false, reason: 'http', errcode: null };
      try {
        const payload: unknown = await response.json();
        return { ok: true, payload };
      } catch (error) {
        return { ok: false, reason: isAbortError(error) ? 'timeout' : 'malformed', errcode: null };
      }
    } catch (error) {
      return { ok: false, reason: isAbortError(error) ? 'timeout' : 'http', errcode: null };
    }
  }

  private get fetchFn(): typeof fetch {
    return this.options.fetchImpl ?? fetch;
  }

  private async getJson(url: string): Promise<unknown> {
    const response = await this.fetchFn(url, {
      method: 'GET',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('WeChat token HTTP request failed');
    return response.json();
  }
}
