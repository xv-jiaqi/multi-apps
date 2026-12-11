import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import { wechatSignature } from '../src/modules/content-security/content-security.callback.controller';
import { sentryInitOptions } from '../src/common/sentry-options';

/**
 * What finally leaves the process for Sentry, with a real Nest app on a real
 * HTTP server, the real Sentry.init, and every request sampled. Nothing in
 * the serialized envelope may contain a replayable parameter, whichever
 * field the SDK put it in (CH-254 re-review, round 3).
 */

const TOKEN = 'cbtoken254sentry';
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

  it.each([
    '/internal/wechat/media-check',
    '/internal/wechat/media-check/',
    '/INTERNAL/wechat/media-check',
    '/Internal/WeChat/Media-Check/',
  ])('carries no request body after a sampled 503 on %s', async (path) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = probe('nonce');
    const signature = wechatSignature({ token: TOKEN, timestamp, nonce });
    const encrypt = probe('Encrypt');
    const response = await request(app.getHttpServer())
      .post(path)
      .query({ signature, timestamp, nonce })
      .send({
        trace_id: 'tr-sentry-body',
        result: { suggest: 'pass' },
        ToUserName: 'gh_probe',
        Encrypt: encrypt,
      });
    expect(response.status).toBe(503);

    const envelope = await flushed();
    expect(envelope).toContain('"type":"transaction"');
    expect(envelope).toContain('"type":"event"');
    expect(envelope).toContain('"method":"POST"');
    expect(envelope).not.toContain(encrypt);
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
});
