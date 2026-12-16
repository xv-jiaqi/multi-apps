import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { request as httpRequest } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import { wechatSignature } from '../src/modules/content-security/content-security.callback.controller';
import { z } from 'zod';
import { sentryInitOptions } from '../src/common/sentry-options';
import { fakeEncodingAesKey, securePush } from './fixtures/wechat-secure-push';

/**
 * What finally leaves the process for Sentry, with a real Nest app on a real
 * HTTP server, the real Sentry.init, and every request sampled. Nothing in
 * the serialized envelope may contain a replayable parameter, whichever
 * field the SDK put it in (CH-254 re-review, round 3).
 */

const TOKEN = 'cbtoken254sentry';
const SentryEventSchema = z.looseObject({
  contexts: z.looseObject({
    trace: z.looseObject({ data: z.record(z.string(), z.unknown()).optional() }).optional(),
  }),
  request: z
    .looseObject({
      url: z.string(),
      headers: z.record(z.string(), z.string()),
      cookies: z.unknown().optional(),
    })
    .optional(),
});
type SentryEvent = z.infer<typeof SentryEventSchema>;
const probe = (label: string) => `${label}-${randomUUID()}`;

describe('Sentry envelopes of failing and sampled requests (CH-254)', () => {
  const sent: string[] = [];
  let app: INestApplication;
  const saved = {
    token: process.env.WECHAT_MEDIA_CHECK_CALLBACK_TOKEN,
    host: process.env.REDIS_HOST,
    port: process.env.REDIS_PORT,
  };

  beforeAll(async () => {
    Sentry.init({
      ...sentryInitOptions(
        { SENTRY_DSN: 'https://public@o0.ingest.sentry.io/0', NODE_ENV: 'test' },
        (options) =>
          Sentry.createTransport(options, async (req) => {
            sent.push(typeof req.body === 'string' ? req.body : new TextDecoder().decode(req.body));
            return { statusCode: 200 };
          }),
      ),
      tracesSampleRate: 1,
    });
    process.env.WECHAT_MEDIA_CHECK_CALLBACK_TOKEN = TOKEN;
    // Nothing listens here, so the callback's replay claim fails with a 503.
    process.env.REDIS_HOST = '127.0.0.1';
    process.env.REDIS_PORT = '6390';
    app = await createApp();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await Sentry.close(2_000);
    process.env.WECHAT_MEDIA_CHECK_CALLBACK_TOKEN = saved.token;
    if (saved.host === undefined) delete process.env.REDIS_HOST;
    else process.env.REDIS_HOST = saved.host;
    if (saved.port === undefined) delete process.env.REDIS_PORT;
    else process.env.REDIS_PORT = saved.port;
  });

  beforeEach(() => {
    sent.length = 0;
  });

  async function flushed(): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, 200));
    await Sentry.flush(2_000);
    return sent.join('\n');
  }

  it('carries no signed callback parameter after a sampled 503', async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = probe('nonce');
    const echostr = probe('echo');
    const signature = wechatSignature({ token: TOKEN, timestamp, nonce });
    const response = await request(app.getHttpServer())
      .post('/internal/wechat/media-check')
      .query({ signature, timestamp, nonce, echostr })
      .send({ trace_id: 'tr-sentry-envelope', result: { suggest: 'pass' } });
    expect(response.status).toBe(503);

    const envelope = await flushed();
    expect(envelope).toContain('"type":"transaction"');
    expect(envelope).toContain('"type":"event"');
    expect(envelope).toContain('/internal/wechat/media-check');
    for (const leak of [signature, nonce, echostr, `timestamp=${timestamp}`]) {
      expect(envelope).not.toContain(leak);
    }
  });

  it('carries no Encrypt, msg_signature, openid, plaintext or EncodingAESKey after a secure-mode 503 (CH-257 AC257-5)', async () => {
    const key = fakeEncodingAesKey();
    const marker = probe('plaintext');
    const before = {
      mode: process.env.WECHAT_MEDIA_CHECK_CALLBACK_MODE,
      key: process.env.WECHAT_MEDIA_CHECK_ENCODING_AES_KEY,
      appId: process.env.WECHAT_APP_ID,
    };
    process.env.WECHAT_MEDIA_CHECK_CALLBACK_MODE = 'secure';
    process.env.WECHAT_MEDIA_CHECK_ENCODING_AES_KEY = key;
    process.env.WECHAT_APP_ID = 'wx-fake-sentry';
    try {
      const signed = securePush({
        token: TOKEN,
        encodingAesKey: key,
        appId: 'wx-fake-sentry',
        message: JSON.stringify({
          trace_id: 'tr-sentry-secure',
          result: { suggest: 'pass' },
          errmsg: marker,
        }),
      });
      const response = await request(app.getHttpServer())
        .post('/internal/wechat/media-check')
        .query(signed.query)
        .send(signed.body);
      expect(response.status).toBe(503);

      const envelope = await flushed();
      expect(envelope).toContain('"type":"event"');
      expect(envelope).toContain('/internal/wechat/media-check');
      for (const leak of [
        signed.encrypt,
        signed.query.msg_signature,
        signed.query.openid,
        marker,
        key,
      ]) {
        expect(envelope).not.toContain(leak);
      }
    } finally {
      for (const [name, value] of [
        ['WECHAT_MEDIA_CHECK_CALLBACK_MODE', before.mode],
        ['WECHAT_MEDIA_CHECK_ENCODING_AES_KEY', before.key],
        ['WECHAT_APP_ID', before.appId],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  describe.each([
    ['a trailing slash', '/internal/wechat/media-check/'],
    ['upper case', '/INTERNAL/wechat/media-check'],
    ['upper case and a trailing slash', '/INTERNAL/wechat/Media-Check/'],
  ])('secure-mode 503 on the callback path with %s (CH-257 AC257-5)', (_label, path) => {
    it('sends no Encrypt and no request body in its error and transaction events', async () => {
      const key = fakeEncodingAesKey();
      const marker = probe('plaintext');
      const before = {
        mode: process.env.WECHAT_MEDIA_CHECK_CALLBACK_MODE,
        key: process.env.WECHAT_MEDIA_CHECK_ENCODING_AES_KEY,
        appId: process.env.WECHAT_APP_ID,
      };
      process.env.WECHAT_MEDIA_CHECK_CALLBACK_MODE = 'secure';
      process.env.WECHAT_MEDIA_CHECK_ENCODING_AES_KEY = key;
      process.env.WECHAT_APP_ID = 'wx-fake-sentry';
      try {
        const signed = securePush({
          token: TOKEN,
          encodingAesKey: key,
          appId: 'wx-fake-sentry',
          message: JSON.stringify({
            trace_id: 'tr-sentry-secure-variant',
            result: { suggest: 'pass' },
            errmsg: marker,
          }),
        });
        const response = await postRaw(app, path, signed.query, signed.body);
        expect(response).toBe(503);

        await flushed();
        const events = sentEvents(sent);
        const errorEvents = events.filter((event) => event.type === 'event');
        const transactions = events.filter((event) => event.type === 'transaction');
        expect(errorEvents.length).toBeGreaterThan(0);
        expect(transactions.length).toBeGreaterThan(0);
        for (const event of [...errorEvents, ...transactions]) {
          const text = JSON.stringify(event.payload);
          expect(text).not.toContain(signed.encrypt);
          expect(text).not.toContain(marker);
          expect(text).not.toContain(key);
          expect(event.payload.request).toBeDefined();
          expect(event.payload.request).not.toHaveProperty('data');
        }
      } finally {
        for (const [name, value] of [
          ['WECHAT_MEDIA_CHECK_CALLBACK_MODE', before.mode],
          ['WECHAT_MEDIA_CHECK_ENCODING_AES_KEY', before.key],
          ['WECHAT_APP_ID', before.appId],
        ] as const) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    });
  });

  it('carries no msg_signature or openid after a sampled request (CH-257)', async () => {
    const msgSignature = probe('msgsig');
    const openid = probe('openid');
    const response = await request(app.getHttpServer())
      .get('/trpc/forum.topics.bySlug')
      .query({
        batch: '1',
        input: JSON.stringify({ 0: { json: { slug: 'none' } } }),
        msg_signature: msgSignature,
        openid,
      });
    expect(response.status).toBeLessThan(500);

    const envelope = await flushed();
    expect(envelope).toContain('"type":"transaction"');
    expect(envelope).toContain('/trpc/forum.topics.bySlug');
    for (const leak of [msgSignature, openid]) {
      expect(envelope).not.toContain(leak);
    }
  });

  it.each([
    '/internal/wechat/media-check',
    '/internal/wechat/media-check/',
    '/INTERNAL/wechat/media-check',
    '/Internal/WeChat/Media-Check/',
  ])('carries no request body after a sampled 503 on %s', async (path) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = probe('nonce');
    const signature = wechatSignature({ token: TOKEN, timestamp, nonce });
    // Plain mode answers a body with Encrypt with 401 mode_mismatch (CH-257
    // PR B), so the plain push carries its marker in errmsg; the secure-mode
    // Encrypt case is the describe.each above.
    const marker = probe('body');
    const response = await request(app.getHttpServer())
      .post(path)
      .query({ signature, timestamp, nonce })
      .send({
        trace_id: 'tr-sentry-body',
        result: { suggest: 'pass' },
        ToUserName: 'gh_probe',
        errmsg: marker,
      });
    expect(response.status).toBe(503);

    const envelope = await flushed();
    expect(envelope).toContain('"type":"transaction"');
    expect(envelope).toContain('"type":"event"');
    expect(envelope).toContain('"method":"POST"');
    expect(envelope).not.toContain(marker);
    expect(envelope).not.toContain('gh_probe');
  });

  it('carries no ?input= payload after a sampled tRPC GET', async () => {
    const payload = probe('payload');
    const input = JSON.stringify({ 0: { json: { slug: payload } } });
    const response = await request(app.getHttpServer())
      .get('/trpc/forum.topics.bySlug')
      .query({ batch: '1', input });
    expect(response.status).toBeLessThan(500);

    const envelope = await flushed();
    expect(envelope).toContain('"type":"transaction"');
    expect(envelope).toContain('/trpc/forum.topics.bySlug');
    expect(envelope).not.toContain(payload);
    expect(envelope).not.toContain(encodeURIComponent(payload));
  });

  /** Every envelope line that is an event: it has contexts. Item headers do not. */
  function events(envelope: string): SentryEvent[] {
    return envelope.split('\n').flatMap((line) => {
      try {
        const parsed = SentryEventSchema.safeParse(JSON.parse(line));
        return parsed.success ? [parsed.data] : [];
      } catch {
        return [];
      }
    });
  }

  const CREDENTIALS = () => ({
    jwt: `eyJhbGciOiJub25lIn0.${probe('payload')}.${probe('sig')}`,
    session: probe('session'),
    otherCookie: probe('othercookie'),
    callbackToken: probe('cbheader'),
    apiKey: probe('apikey'),
  });

  it.each(['/internal/wechat/media-check', '/trpc/forum.topics.bySlug'])(
    'carries no credential header, cookie or callback token after a sampled request on %s',
    async (path) => {
      const secret = CREDENTIALS();
      const timestamp = String(Math.floor(Date.now() / 1000));
      const nonce = probe('nonce');
      const signature = wechatSignature({ token: TOKEN, timestamp, nonce });
      const base = request(app.getHttpServer());
      const req = path.startsWith('/trpc/')
        ? base
            .get(path)
            .query({ batch: '1', input: JSON.stringify({ 0: { json: { slug: 'cred-probe' } } }) })
        : base
            .post(path)
            .query({ signature, timestamp, nonce })
            .send({ trace_id: 'tr-sentry-cred', result: { suggest: 'pass' } });
      await req
        .set('Authorization', `Bearer ${secret.jwt}`)
        .set('Cookie', `session=${secret.session}; theme=${secret.otherCookie}`)
        .set('X-Callback-Token', secret.callbackToken)
        .set('X-Api-Key', secret.apiKey)
        .set('X-Request-Id', 'keep-this-request-id')
        .set('User-Agent', 'sentry-cred-probe/1');

      const envelope = await flushed();
      expect(envelope).toContain('"type":"transaction"');
      // The 503 of the callback also captures an error event.
      if (!path.startsWith('/trpc/')) expect(envelope).toContain('"type":"event"');
      const leaked = Object.entries(secret)
        .filter(([, value]) => envelope.includes(value))
        .map(([name]) => name);
      expect(leaked).toEqual([]);

      const withRequest = events(envelope).filter((event) => event.request !== undefined);
      expect(withRequest.length).toBeGreaterThan(0);
      for (const event of withRequest) {
        expect(event.request.cookies).toBeUndefined();
        expect(event.request.headers.authorization).toBe('[Redacted]');
        expect(event.request.headers.cookie).toBe('[Redacted]');
        expect(event.request.headers['x-callback-token']).toBe('[Redacted]');
        expect(event.request.headers['x-api-key']).toBe('[Redacted]');
        // What helps debugging stays.
        expect(event.request.headers['x-request-id']).toBe('keep-this-request-id');
        expect(event.request.headers['user-agent']).toBe('sentry-cred-probe/1');
        expect(event.request.url).toContain(path);
      }
      const traceData = withRequest.flatMap((event) =>
        Object.keys(event.contexts?.trace?.data ?? {}),
      );
      expect(
        traceData.filter((key) =>
          /^http\.request\.header\.(authorization|cookie|x_callback_token|x_api_key)/.test(key),
        ),
      ).toEqual([]);
      expect(traceData).toContain('http.request.header.x_request_id');
    },
  );
});

/**
 * Sends a POST with the request target exactly as written. supertest goes
 * through the URL parser, which would rewrite some path variants.
 */
function postRaw(
  app: INestApplication,
  path: string,
  query: Record<string, string>,
  body: unknown,
): Promise<number | undefined> {
  const server = app.getHttpServer();
  return new Promise((resolve, reject) => {
    if (!server.listening) server.listen(0);
    const address = server.address();
    if (address === null || typeof address === 'string') {
      reject(new Error('no TCP port'));
      return;
    }
    const payload = JSON.stringify(body);
    const target = path + '?' + new URLSearchParams(query).toString();
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: address.port,
        method: 'POST',
        path: target,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

type SentEvent = {
  type: string;
  payload: Record<string, unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Splits the captured envelopes into their items. Each item is an item header
 * line ({"type":"event"} or {"type":"transaction"}) followed by its payload.
 */
function sentEvents(envelopes: string[]): SentEvent[] {
  const events: SentEvent[] = [];
  for (const envelope of envelopes) {
    const lines = envelope.split('\n');
    for (let i = 0; i < lines.length - 1; i += 1) {
      const header: unknown = JSON.parse(lines[i] ?? '');
      if (!isRecord(header)) continue;
      if (header.type !== 'event' && header.type !== 'transaction') continue;
      const payload: unknown = JSON.parse(lines[i + 1] ?? '');
      if (!isRecord(payload)) continue;
      events.push({ type: header.type, payload });
      i += 1;
    }
  }
  return events;
}
