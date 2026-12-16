jest.mock('@sentry/node', () => {
  const actual = jest.requireActual('@sentry/node');
  if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) {
    throw new Error('@sentry/node mock expected an object');
  }
  return {
    ...actual,
    captureMessage: jest.fn(() => 'event-id'),
    captureException: jest.fn(() => 'event-id'),
  };
});

import { Logger, type INestApplication } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import type Redis from 'ioredis';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import {
  secureReplayKey,
  wechatSignature,
} from '../src/modules/content-security/content-security.callback.controller';
import { msgSignature } from '../src/modules/content-security/wechat-crypto';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { REDIS_CLIENT } from '../src/modules/redis/redis.service';
import { encryptMessage, fakeEncodingAesKey, securePush } from './fixtures/wechat-secure-push';

/**
 * CH-257 PR B: security-mode callbacks (AC257-2, AC257-5) and the plain-mode
 * mode_mismatch rejection (AC257-3). The mode comes from config only. Only
 * fake tokens, keys and app ids are used.
 */

const TOKEN = 'cbtoken257e2e';
const APP_ID = 'wx-fake-appid-257';
const KEY = fakeEncodingAesKey();
const PATH = '/internal/wechat/media-check';
const RUN = Date.now().toString(36);
const PLAIN_MARKER = 'PLAINTEXT_MARKER_257';

const ENV_KEYS = [
  'WECHAT_MEDIA_CHECK_CALLBACK_TOKEN',
  'WECHAT_MEDIA_CHECK_CALLBACK_MODE',
  'WECHAT_MEDIA_CHECK_ENCODING_AES_KEY',
  'WECHAT_APP_ID',
  'NODE_ENV',
  'ENV_NAME',
] as const;

function wechatPush(traceId: string, suggest: 'pass' | 'review' | 'risky') {
  return {
    ToUserName: 'gh_test',
    FromUserName: 'o-platform',
    CreateTime: Math.floor(Date.now() / 1000),
    MsgType: 'event',
    Event: 'wxa_media_check',
    appid: APP_ID,
    trace_id: traceId,
    version: 2,
    errcode: 0,
    errmsg: PLAIN_MARKER,
    result: { suggest, label: 100 },
  };
}

function push(traceId: string, suggest: 'pass' | 'review' | 'risky' = 'pass', skewSeconds = 0) {
  return securePush({
    token: TOKEN,
    encodingAesKey: KEY,
    appId: APP_ID,
    message: JSON.stringify(wechatPush(traceId, suggest)),
    skewSeconds,
  });
}

function plainSigned() {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = String(Math.floor(Math.random() * 1e9));
  return { signature: wechatSignature({ token: TOKEN, timestamp, nonce }), timestamp, nonce };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

describe('WeChat media-check callback, security mode and mode_mismatch (CH-257)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let userId = '';
  let seq = 0;
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
  let warn: jest.SpyInstance;

  function warnings(): Array<Record<string, unknown>> {
    return warn.mock.calls
      .map((call: unknown[]) => call[0])
      .filter((line: unknown): line is string => typeof line === 'string')
      .flatMap((line: string) => {
        const start = line.indexOf('{');
        if (start < 0) return [];
        const parsed: unknown = JSON.parse(line.slice(start));
        return isRecord(parsed) ? [parsed] : [];
      });
  }

  function rejections(): Array<Record<string, unknown>> {
    return warnings().filter((line) => line.event === 'wechat_callback_rejected');
  }

  /** AC257-5: nothing secret or decrypted reaches a log line or a Sentry call. */
  function expectNoSecretsLeaked(secrets: string[]) {
    const logged = JSON.stringify(warn.mock.calls);
    const sentry = JSON.stringify([
      jest.mocked(Sentry.captureMessage).mock.calls,
      jest.mocked(Sentry.captureException).mock.calls,
    ]);
    for (const secret of [...secrets, KEY, PLAIN_MARKER]) {
      expect(logged).not.toContain(secret);
      expect(sentry).not.toContain(secret);
    }
  }

  function secureEnv(overrides: Partial<Record<(typeof ENV_KEYS)[number], string>> = {}) {
    process.env.WECHAT_MEDIA_CHECK_CALLBACK_MODE = 'secure';
    process.env.WECHAT_MEDIA_CHECK_ENCODING_AES_KEY = KEY;
    process.env.WECHAT_APP_ID = APP_ID;
    for (const [key, value] of Object.entries(overrides)) process.env[key] = value;
  }

  /** A topic in status whose earlier check (risky image / review text) backs it, plus one pending image. */
  async function pendingTopic(traceId: string, status: 'REVIEW' | 'RISKY' = 'REVIEW') {
    seq += 1;
    const topic = await prisma.topic.create({
      data: {
        slug: 'cb257-' + RUN + '-' + seq,
        title: 'secure callback topic',
        body: 'secure callback body',
        userId,
        safetyStatus: status,
      },
    });
    await prisma.contentSafetyCheck.create({
      data: {
        actorId: userId,
        actorUsername: 'cb257',
        targetType: 'TOPIC',
        targetId: topic.id,
        kind: 'IMAGE',
        scene: 3,
        excerpt: 'x',
        result: 'pending',
        traceId,
        mediaUrl: 'https://img.cardhub.test/cb257.png',
      },
    });
    if (status === 'RISKY') {
      await prisma.contentSafetyCheck.create({
        data: {
          actorId: userId,
          actorUsername: 'cb257',
          targetType: 'TOPIC',
          targetId: topic.id,
          kind: 'IMAGE',
          scene: 3,
          excerpt: 'x',
          result: 'risky',
          traceId: traceId + '-risky',
          mediaUrl: 'https://img.cardhub.test/cb257-risky.png',
        },
      });
    }
    return topic.id;
  }

  async function state(traceId: string, topicId: string) {
    const check = await prisma.contentSafetyCheck.findUniqueOrThrow({ where: { traceId } });
    const topic = await prisma.topic.findUniqueOrThrow({ where: { id: topicId } });
    return { check: check.result, topic: topic.safetyStatus };
  }

  function post(query: object, body: unknown) {
    return request(app.getHttpServer())
      .post(PATH)
      .query(query)
      .send(body as object);
  }

  beforeAll(async () => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];
    process.env.WECHAT_MEDIA_CHECK_CALLBACK_TOKEN = TOKEN;
    app = await createApp();
    await app.init();
    prisma = app.get(PrismaService);
    userId = (
      await prisma.user.create({
        data: {
          email: 'cb257-' + RUN + '@cardhub.test',
          username: ('cb257' + RUN).slice(0, 24),
          password: 'x',
        },
      })
    ).id;
  });

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    process.env.WECHAT_MEDIA_CHECK_CALLBACK_TOKEN = TOKEN;
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.mocked(Sentry.captureMessage).mockClear();
    jest.mocked(Sentry.captureException).mockClear();
  });

  afterEach(() => warn.mockRestore());

  afterAll(async () => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await app?.close();
  });

  describe('secure mode accepts a correct push', () => {
    it('answers 200 "success", updates the row and the topic', async () => {
      secureEnv();
      const traceId = 'tr-sec-ok-' + RUN;
      const topicId = await pendingTopic(traceId);
      const { query, body } = push(traceId, 'pass');
      const response = await post(query, body);
      expect(response.status).toBe(200);
      expect(response.text).toBe('success');
      expect(response.headers['content-type']).toMatch(/^text\/plain/);
      expect(await state(traceId, topicId)).toEqual({ check: 'pass', topic: 'PASS' });
      expect(rejections()).toHaveLength(0);
    });

    it('does not turn a RISKY topic back to PASS', async () => {
      secureEnv();
      const traceId = 'tr-sec-risky-' + RUN;
      const topicId = await pendingTopic(traceId, 'RISKY');
      const { query, body } = push(traceId, 'pass');
      expect((await post(query, body)).status).toBe(200);
      expect((await state(traceId, topicId)).topic).toBe('RISKY');
    });

    it('does not turn a REVIEW topic (held by a review text check) back to PASS', async () => {
      secureEnv();
      const traceId = 'tr-sec-held-' + RUN;
      const topicId = await pendingTopic(traceId, 'REVIEW');
      await prisma.contentSafetyCheck.create({
        data: {
          actorId: userId,
          actorUsername: 'cb257',
          targetType: 'TOPIC',
          targetId: topicId,
          kind: 'TEXT',
          scene: 3,
          excerpt: 'x',
          result: 'review',
        },
      });
      const { query, body } = push(traceId, 'pass');
      expect((await post(query, body)).status).toBe(200);
      expect(await state(traceId, topicId)).toEqual({ check: 'pass', topic: 'REVIEW' });
    });

    it('keeps REVIEW on a review result', async () => {
      secureEnv();
      const traceId = 'tr-sec-review-' + RUN;
      const topicId = await pendingTopic(traceId, 'REVIEW');
      const { query, body } = push(traceId, 'review');
      expect((await post(query, body)).status).toBe(200);
      expect((await state(traceId, topicId)).topic).toBe('REVIEW');
    });

    it('answers 200 "success" to a replay without processing it again, and claims a v2 key', async () => {
      secureEnv();
      const traceId = 'tr-sec-replay-' + RUN;
      const topicId = await pendingTopic(traceId);
      const signed = push(traceId, 'pass');
      const redis = app.get<Redis>(REDIS_CLIENT);
      const key = secureReplayKey(signed.query);
      expect(key.startsWith('cardhub:wxcb:v2:')).toBe(true);
      expect((await post(signed.query, signed.body)).status).toBe(200);
      expect(await redis.exists(key)).toBe(1);
      await prisma.contentSafetyCheck.update({ where: { traceId }, data: { result: 'pending' } });
      const again = await post(signed.query, signed.body);
      expect(again.status).toBe(200);
      expect(again.text).toBe('success');
      expect((await state(traceId, topicId)).check).toBe('pending');
    });
  });

  describe('secure mode fails closed and writes nothing (AC257-2, AC257-5)', () => {
    type Case = {
      label: string;
      reason: string;
      env?: Partial<Record<(typeof ENV_KEYS)[number], string>>;
      header?: string;
      make: (traceId: string) => { query: object; body: unknown };
    };
    const cases: Case[] = [
      {
        label: 'a wrong msg_signature',
        reason: 'bad_msg_signature',
        make: (traceId) => {
          const p = push(traceId);
          return { query: { ...p.query, msg_signature: '0'.repeat(40) }, body: p.body };
        },
      },
      {
        label: 'a msg_signature made with another token',
        reason: 'bad_msg_signature',
        make: (traceId) => {
          const p = push(traceId);
          const sig = msgSignature({
            token: 'other-token',
            timestamp: p.query.timestamp,
            nonce: p.query.nonce,
            encrypt: p.encrypt,
          });
          return { query: { ...p.query, msg_signature: sig }, body: p.body };
        },
      },
      {
        label: 'no msg_signature',
        reason: 'missing_msg_signature',
        make: (traceId) => {
          const p = push(traceId);
          const { msg_signature: _dropped, ...query } = p.query;
          return { query, body: p.body };
        },
      },
      {
        label: 'only a correct plain signature with a plaintext body (no downgrade)',
        reason: 'missing_msg_signature',
        make: (traceId) => ({ query: plainSigned(), body: wechatPush(traceId, 'pass') }),
      },
      {
        label: 'a body whose Encrypt is not a string',
        reason: 'missing_msg_signature',
        make: (traceId) => {
          const p = push(traceId);
          return { query: p.query, body: { ToUserName: 'gh_test', Encrypt: 12345 } };
        },
      },
      {
        label: 'the x-callback-token header under a dev config',
        reason: 'secure_header_refused',
        header: TOKEN,
        make: (traceId) => push(traceId),
      },
      {
        label: 'the x-callback-token header under the staging config',
        reason: 'secure_header_refused',
        header: TOKEN,
        env: { NODE_ENV: 'production', ENV_NAME: 'staging' },
        make: () => ({ query: {}, body: { trace_id: 'x' } }),
      },
      {
        label: 'no EncodingAESKey, even with a correct plain signature (never falls back to plain)',
        reason: 'secure_not_configured',
        env: { WECHAT_MEDIA_CHECK_ENCODING_AES_KEY: '' },
        make: (traceId) => ({ query: plainSigned(), body: wechatPush(traceId, 'pass') }),
      },
      {
        label: 'no EncodingAESKey, with an otherwise correct secure push',
        reason: 'secure_not_configured',
        env: { WECHAT_MEDIA_CHECK_ENCODING_AES_KEY: '' },
        make: (traceId) => push(traceId),
      },
      {
        label: 'a malformed EncodingAESKey',
        reason: 'secure_not_configured',
        env: { WECHAT_MEDIA_CHECK_ENCODING_AES_KEY: 'A'.repeat(42) },
        make: (traceId) => push(traceId),
      },
      {
        label: 'no WECHAT_APP_ID',
        reason: 'secure_not_configured',
        env: { WECHAT_APP_ID: '' },
        make: (traceId) => push(traceId),
      },
      {
        label: 'no token, even with a correct plain signature',
        reason: 'secure_not_configured',
        env: { WECHAT_MEDIA_CHECK_CALLBACK_TOKEN: '' },
        make: (traceId) => ({ query: plainSigned(), body: wechatPush(traceId, 'pass') }),
      },
      {
        label: 'ciphertext from another EncodingAESKey with a recomputed msg_signature',
        reason: 'decrypt_failed',
        make: (traceId) => {
          const p = push(traceId);
          const encrypt = encryptMessage({
            encodingAesKey: fakeEncodingAesKey(),
            message: JSON.stringify(wechatPush(traceId, 'pass')),
            appId: APP_ID,
          });
          const sig = msgSignature({
            token: TOKEN,
            timestamp: p.query.timestamp,
            nonce: p.query.nonce,
            encrypt,
          });
          return {
            query: { ...p.query, msg_signature: sig },
            body: { ToUserName: 'gh_test', Encrypt: encrypt },
          };
        },
      },
      {
        label: 'another appid inside the ciphertext',
        reason: 'appid_mismatch',
        make: (traceId) => {
          const p = push(traceId);
          const encrypt = encryptMessage({
            encodingAesKey: KEY,
            message: JSON.stringify(wechatPush(traceId, 'pass')),
            appId: 'wx-other-app',
          });
          const sig = msgSignature({
            token: TOKEN,
            timestamp: p.query.timestamp,
            nonce: p.query.nonce,
            encrypt,
          });
          return {
            query: { ...p.query, msg_signature: sig },
            body: { ToUserName: 'gh_test', Encrypt: encrypt },
          };
        },
      },
      {
        label: 'a timestamp more than 300 s old',
        reason: 'stale_timestamp',
        make: (traceId) => push(traceId, 'pass', -301),
      },
      {
        label: 'a timestamp more than 300 s ahead',
        reason: 'stale_timestamp',
        make: (traceId) => push(traceId, 'pass', 301),
      },
    ];

    it.each(cases)('answers 401 to $label and logs $reason only', async (c) => {
      secureEnv(c.env);
      const traceId = 'tr-sec-rej-' + RUN + '-' + c.label.replace(/\W+/g, '-').slice(0, 40);
      const topicId = await pendingTopic(traceId);
      const { query, body } = c.make(traceId);
      let req = request(app.getHttpServer()).post(PATH).query(query);
      if (c.header) req = req.set('x-callback-token', c.header);
      const response = await req.send(body as object);
      expect(response.status).toBe(401);
      expect(JSON.stringify(response.body)).not.toContain(PLAIN_MARKER);
      const rejected = rejections();
      expect(rejected).toHaveLength(1);
      expect(rejected[0]).toEqual({
        event: 'wechat_callback_rejected',
        reason: c.reason,
        ip: expect.any(String),
      });
      const encrypt = isRecord(body) && typeof body.Encrypt === 'string' ? [body.Encrypt] : [];
      const sig =
        isRecord(query) && typeof query.msg_signature === 'string' ? [query.msg_signature] : [];
      expectNoSecretsLeaked([...encrypt, ...sig]);
      expect(await state(traceId, topicId)).toEqual({ check: 'pending', topic: 'REVIEW' });
    });

    it('answers 400 when the decrypted message is not a media-check push, without parser text', async () => {
      secureEnv();
      for (const message of [
        '{"trace_id":"' + PLAIN_MARKER + '",}',
        JSON.stringify({ note: PLAIN_MARKER }),
      ]) {
        warn.mockClear();
        const p = securePush({ token: TOKEN, encodingAesKey: KEY, appId: APP_ID, message });
        const response = await post(p.query, p.body);
        expect(response.status).toBe(400);
        const text = JSON.stringify(response.body) + response.text;
        expect(text).not.toContain(PLAIN_MARKER);
        expect(text).not.toMatch(/Unexpected|JSON\.parse|position|SyntaxError|zod|trace_id/i);
        expect(rejections()).toEqual([
          { event: 'wechat_callback_rejected', reason: 'bad_plaintext', ip: expect.any(String) },
        ]);
        expectNoSecretsLeaked([p.encrypt, p.query.msg_signature]);
      }
    });

    it('answers 413 to an oversized body without echoing it', async () => {
      secureEnv();
      const p = push('tr-sec-413');
      const response = await request(app.getHttpServer())
        .post(PATH)
        .query(p.query)
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ Encrypt: p.encrypt, pad: PLAIN_MARKER + 'x'.repeat(120 * 1024) }));
      expect(response.status).toBe(413);
      expect(response.body).toEqual({ statusCode: 413, message: expect.any(String) });
      expect(JSON.stringify(response.body)).not.toContain(PLAIN_MARKER);
    });

    it('answers 400 to malformed JSON without parser text', async () => {
      secureEnv();
      const p = push('tr-sec-400');
      const response = await request(app.getHttpServer())
        .post(PATH)
        .query(p.query)
        .set('Content-Type', 'application/json')
        .send('{"Encrypt":"' + PLAIN_MARKER + '",}');
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ statusCode: 400, message: expect.any(String) });
      const text = JSON.stringify(response.body);
      expect(text).not.toContain(PLAIN_MARKER);
      expect(text).not.toMatch(/Unexpected|JSON\.parse|position|SyntaxError/i);
    });

    it('fails closed with 503 when Redis is down, without touching the row', async () => {
      secureEnv();
      const traceId = 'tr-sec-redis-down-' + RUN;
      const topicId = await pendingTopic(traceId);
      const previousHost = process.env.REDIS_HOST;
      const previousPort = process.env.REDIS_PORT;
      process.env.REDIS_HOST = '127.0.0.1';
      process.env.REDIS_PORT = '6390';
      let deadApp: INestApplication | undefined;
      try {
        deadApp = await createApp();
        await deadApp.init();
        const p = push(traceId);
        const response = await request(deadApp.getHttpServer())
          .post(PATH)
          .query(p.query)
          .send(p.body);
        expect(response.status).toBe(503);
        expect(await state(traceId, topicId)).toEqual({ check: 'pending', topic: 'REVIEW' });
        expectNoSecretsLeaked([p.encrypt, p.query.msg_signature]);
      } finally {
        await deadApp?.close();
        if (previousHost === undefined) delete process.env.REDIS_HOST;
        else process.env.REDIS_HOST = previousHost;
        if (previousPort === undefined) delete process.env.REDIS_PORT;
        else process.env.REDIS_PORT = previousPort;
      }
    });

    it('keeps the GET handshake as in plain mode: plain signature, echostr echoed', async () => {
      secureEnv();
      const ok = await request(app.getHttpServer())
        .get(PATH)
        .query({ ...plainSigned(), echostr: 'echo-257' });
      expect(ok.status).toBe(200);
      expect(ok.text).toBe('echo-257');
      const bad = await request(app.getHttpServer())
        .get(PATH)
        .query({ ...plainSigned(), signature: '0'.repeat(40), echostr: 'echo-257' });
      expect(bad.status).toBe(401);
    });
  });

  describe('plain mode refuses security-mode requests (AC257-3)', () => {
    it.each(['', 'plain'])(
      'MODE=%j: msg_signature in the query → 401 mode_mismatch, nothing written',
      async (mode) => {
        process.env.WECHAT_MEDIA_CHECK_CALLBACK_MODE = mode;
        const traceId = 'tr-mm-q-' + RUN + '-' + (mode || 'empty');
        const topicId = await pendingTopic(traceId);
        const response = await post(
          { ...plainSigned(), msg_signature: 'a'.repeat(40) },
          wechatPush(traceId, 'pass'),
        );
        expect(response.status).toBe(401);
        expect(rejections()).toEqual([
          { event: 'wechat_callback_rejected', reason: 'mode_mismatch', ip: expect.any(String) },
        ]);
        expect(await state(traceId, topicId)).toEqual({ check: 'pending', topic: 'REVIEW' });
      },
    );

    it('a body with Encrypt (a real security-mode push) → 401 mode_mismatch, nothing logged from it', async () => {
      const traceId = 'tr-mm-b-' + RUN;
      const topicId = await pendingTopic(traceId);
      const p = push(traceId);
      const response = await post({ ...plainSigned(), openid: 'o-x', encrypt_type: 'aes' }, p.body);
      expect(response.status).toBe(401);
      expect(rejections()).toEqual([
        { event: 'wechat_callback_rejected', reason: 'mode_mismatch', ip: expect.any(String) },
      ]);
      expectNoSecretsLeaked([p.encrypt, p.query.msg_signature]);
      expect(await state(traceId, topicId)).toEqual({ check: 'pending', topic: 'REVIEW' });
    });

    it('still answers {ok:true} to a correct plain push (unchanged)', async () => {
      const traceId = 'tr-mm-plain-' + RUN;
      const topicId = await pendingTopic(traceId);
      const response = await post(plainSigned(), wechatPush(traceId, 'pass'));
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ ok: true });
      expect(await state(traceId, topicId)).toEqual({ check: 'pass', topic: 'PASS' });
    });
  });
});
