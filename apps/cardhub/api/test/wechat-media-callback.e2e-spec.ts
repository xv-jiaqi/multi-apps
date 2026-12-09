jest.mock('@sentry/node', () => {
  const actual = jest.requireActual('@sentry/node');
  if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) {
    throw new Error('@sentry/node mock expected an object');
  }
  return { ...actual, captureMessage: jest.fn(() => 'event-id') };
});

import { Logger, type INestApplication } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import type Redis from 'ioredis';
import {
  callbackReplayKey,
  wechatSignature,
} from '../src/modules/content-security/content-security.callback.controller';
import { REDIS_CLIENT } from '../src/modules/redis/redis.service';
import { ContentSecurityService } from '../src/modules/content-security/content-security.service';
import type { WechatSecCheckClient } from '../src/modules/content-security/wechat-sec-check.client';
import { readContentSecurityEnv } from '../src/config/content-security-env';
import { PrismaService } from '../src/modules/prisma/prisma.service';

/**
 * CH-254: the media-check callback is authenticated the way WeChat message
 * push signs requests (sha1 over token, timestamp, nonce). The old
 * x-callback-token header is a dev/staging test path only.
 */

const TOKEN = 'cbtoken254e2e';
const PATH = '/internal/wechat/media-check';
const BODY_MARKER = 'CALLBACK_BODY_MARKER_254';
const RUN = Date.now().toString(36);

function signedQuery(token = TOKEN, skewSeconds = 0) {
  const timestamp = String(Math.floor(Date.now() / 1000) + skewSeconds);
  const nonce = String(Math.floor(Math.random() * 1e9));
  return { signature: wechatSignature({ token, timestamp, nonce }), timestamp, nonce };
}

function wechatPush(traceId: string, suggest: 'pass' | 'review' | 'risky') {
  return {
    ToUserName: 'gh_test',
    FromUserName: 'o-platform',
    CreateTime: Math.floor(Date.now() / 1000),
    MsgType: 'event',
    Event: 'wxa_media_check',
    appid: 'wx-test',
    trace_id: traceId,
    version: 2,
    detail: [{ strategy: 'content_model', errcode: 0, suggest, label: 100 }],
    errcode: 0,
    errmsg: 'ok',
    result: { suggest, label: 100 },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

describe('WeChat media-check callback (CH-254 AC8-10)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let userId = '';
  let seq = 0;
  const saved = {
    token: process.env.WECHAT_MEDIA_CHECK_CALLBACK_TOKEN,
    nodeEnv: process.env.NODE_ENV,
    envName: process.env.ENV_NAME,
  };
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

  async function topicWithChecks(args: {
    status: 'REVIEW' | 'RISKY' | 'UNCHECKED';
    checks: Array<{ kind: 'TEXT' | 'IMAGE'; result: string; traceId?: string }>;
  }) {
    seq += 1;
    const topic = await prisma.topic.create({
      data: {
        slug: `cb-${RUN}-${seq}`,
        title: 'callback topic',
        body: 'callback body',
        userId,
        safetyStatus: args.status,
      },
    });
    for (const check of args.checks) {
      await prisma.contentSafetyCheck.create({
        data: {
          actorId: userId,
          actorUsername: 'cb',
          targetType: 'TOPIC',
          targetId: topic.id,
          kind: check.kind,
          scene: 3,
          excerpt: 'x',
          result: check.result,
          traceId: check.traceId,
          mediaUrl: check.kind === 'IMAGE' ? 'https://img.cardhub.test/cb.png' : undefined,
        },
      });
    }
    return topic.id;
  }

  async function topicStatus(id: string) {
    return (await prisma.topic.findUniqueOrThrow({ where: { id } })).safetyStatus;
  }

  async function checkResult(traceId: string) {
    return (await prisma.contentSafetyCheck.findUniqueOrThrow({ where: { traceId } })).result;
  }

  beforeAll(async () => {
    process.env.WECHAT_MEDIA_CHECK_CALLBACK_TOKEN = TOKEN;
    app = await createApp();
    await app.init();
    prisma = app.get(PrismaService);
    userId = (
      await prisma.user.create({
        data: {
          email: `cb-${RUN}@cardhub.test`,
          username: `cb${RUN}`.slice(0, 24),
          password: 'x',
        },
      })
    ).id;
  });

  beforeEach(() => {
    process.env.WECHAT_MEDIA_CHECK_CALLBACK_TOKEN = TOKEN;
    process.env.NODE_ENV = saved.nodeEnv;
    if (saved.envName === undefined) delete process.env.ENV_NAME;
    else process.env.ENV_NAME = saved.envName;
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.mocked(Sentry.captureMessage).mockClear();
  });

  afterEach(() => warn.mockRestore());

  afterAll(async () => {
    process.env.WECHAT_MEDIA_CHECK_CALLBACK_TOKEN = saved.token;
    process.env.NODE_ENV = saved.nodeEnv;
    await app?.close();
  });

  describe('rejections', () => {
    it.each([
      ['no signature', () => ({}), 'missing_signature'],
      [
        'a wrong signature',
        () => ({ ...signedQuery(), signature: '0'.repeat(40) }),
        'bad_signature',
      ],
      ['a signature made with another token', () => signedQuery('other-token'), 'bad_signature'],
    ] as const)(
      'answers 401 to %s and logs the reason without the body',
      async (_label, makeQuery, reason) => {
        const traceId = `tr-rej-${RUN}-${_label.replace(/\W+/g, '-')}`;
        const topicId = await topicWithChecks({
          status: 'REVIEW',
          checks: [{ kind: 'IMAGE', result: 'pending', traceId }],
        });
        const response = await request(app.getHttpServer())
          .post(PATH)
          .query(makeQuery())
          .send({ ...wechatPush(traceId, 'pass'), errmsg: BODY_MARKER });
        expect(response.status).toBe(401);
        expect(JSON.stringify(response.body)).not.toContain(BODY_MARKER);
        const rejected = warnings().filter((line) => line.event === 'wechat_callback_rejected');
        expect(rejected).toHaveLength(1);
        expect(rejected[0]).toMatchObject({ reason });
        expect(typeof rejected[0]?.ip).toBe('string');
        expect(JSON.stringify(warn.mock.calls)).not.toContain(BODY_MARKER);
        expect(await checkResult(traceId)).toBe('pending');
        expect(await topicStatus(topicId)).toBe('REVIEW');
      },
    );

    it('answers 401 while the token is not configured, even to a matching signature', async () => {
      process.env.WECHAT_MEDIA_CHECK_CALLBACK_TOKEN = '';
      const response = await request(app.getHttpServer())
        .post(PATH)
        .query(signedQuery(''))
        .send(wechatPush('tr-unset', 'pass'));
      expect(response.status).toBe(401);
      expect(warnings().filter((line) => line.reason === 'token_unset')).toHaveLength(1);
    });

    it('does not accept the x-callback-token header under a production config', async () => {
      process.env.NODE_ENV = 'production';
      process.env.ENV_NAME = 'prod';
      expect(readContentSecurityEnv().envName).toBe('prod');
      const traceId = `tr-prodhdr-${RUN}`;
      await topicWithChecks({
        status: 'REVIEW',
        checks: [{ kind: 'IMAGE', result: 'pending', traceId }],
      });
      const response = await request(app.getHttpServer())
        .post(PATH)
        .set('x-callback-token', TOKEN)
        .send(wechatPush(traceId, 'pass'));
      expect(response.status).toBe(401);
      expect(warnings().filter((line) => line.reason === 'header_not_allowed')).toHaveLength(1);
      expect(await checkResult(traceId)).toBe('pending');
    });

    it('still accepts the header on dev and test', async () => {
      const traceId = `tr-devhdr-${RUN}`;
      const topicId = await topicWithChecks({
        status: 'REVIEW',
        checks: [
          { kind: 'TEXT', result: 'pass' },
          { kind: 'IMAGE', result: 'pending', traceId },
        ],
      });
      const response = await request(app.getHttpServer())
        .post(PATH)
        .set('x-callback-token', TOKEN)
        .send(wechatPush(traceId, 'pass'));
      expect(response.status).toBe(200);
      expect(await topicStatus(topicId)).toBe('PASS');
    });
  });

  describe('URL verification handshake', () => {
    it('echoes echostr for a correct signature', async () => {
      const response = await request(app.getHttpServer())
        .get(PATH)
        .query({ ...signedQuery(), echostr: '4375120948345356249' });
      expect(response.status).toBe(200);
      expect(response.text).toBe('4375120948345356249');
      expect(response.headers['content-type']).toMatch(/^text\/plain/);
    });

    it('answers 401 to a wrong signature and does not echo', async () => {
      const response = await request(app.getHttpServer())
        .get(PATH)
        .query({ ...signedQuery('other'), echostr: 'ECHO_MARKER' });
      expect(response.status).toBe(401);
      expect(response.text).not.toContain('ECHO_MARKER');
      expect(warnings().filter((line) => line.event === 'wechat_callback_rejected')).toHaveLength(
        1,
      );
    });
  });

  describe('signed callbacks', () => {
    it('updates the check row and the topic on a correct signature', async () => {
      const traceId = `tr-ok-${RUN}`;
      const topicId = await topicWithChecks({
        status: 'REVIEW',
        checks: [
          { kind: 'TEXT', result: 'pass' },
          { kind: 'IMAGE', result: 'pending', traceId },
        ],
      });
      const first = await request(app.getHttpServer())
        .post(PATH)
        .query(signedQuery())
        .send(wechatPush(traceId, 'pass'));
      expect(first.status).toBe(200);
      expect(await checkResult(traceId)).toBe('pass');
      expect(await topicStatus(topicId)).toBe('PASS');

      const repeat = await request(app.getHttpServer())
        .post(PATH)
        .query(signedQuery())
        .send(wechatPush(traceId, 'risky'));
      expect(repeat.status).toBe(200);
      expect(await checkResult(traceId)).toBe('pass');
      expect(await topicStatus(topicId)).toBe('PASS');
    });

    it('does not turn a RISKY topic back to PASS', async () => {
      const traceId = `tr-risky-${RUN}`;
      const topicId = await topicWithChecks({
        status: 'RISKY',
        checks: [
          { kind: 'TEXT', result: 'pass' },
          { kind: 'IMAGE', result: 'risky', traceId: `tr-risky-a-${RUN}` },
          { kind: 'IMAGE', result: 'pending', traceId },
        ],
      });
      const response = await request(app.getHttpServer())
        .post(PATH)
        .query(signedQuery())
        .send(wechatPush(traceId, 'pass'));
      expect(response.status).toBe(200);
      expect(await topicStatus(topicId)).toBe('RISKY');
    });

    it('does not turn a REVIEW topic back to PASS', async () => {
      const traceId = `tr-review-${RUN}`;
      const topicId = await topicWithChecks({
        status: 'REVIEW',
        checks: [
          { kind: 'TEXT', result: 'review' },
          { kind: 'IMAGE', result: 'pending', traceId },
        ],
      });
      const response = await request(app.getHttpServer())
        .post(PATH)
        .query(signedQuery())
        .send(wechatPush(traceId, 'pass'));
      expect(response.status).toBe(200);
      expect(await topicStatus(topicId)).toBe('REVIEW');
    });

    it('acknowledges a result WeChat marks as failed and leaves the row pending', async () => {
      const traceId = `tr-1008-${RUN}`;
      const topicId = await topicWithChecks({
        status: 'REVIEW',
        checks: [
          { kind: 'TEXT', result: 'pass' },
          { kind: 'IMAGE', result: 'pending', traceId },
        ],
      });
      const response = await request(app.getHttpServer())
        .post(PATH)
        .query(signedQuery())
        .send({
          ...wechatPush(traceId, 'pass'),
          errcode: -1008,
          errmsg: 'download error',
          result: undefined,
        });
      expect(response.status).toBe(200);
      expect(await checkResult(traceId)).toBe('pending');
      expect(await topicStatus(topicId)).toBe('REVIEW');
      expect(warnings().filter((line) => line.event === 'wechat_media_result_failed')).toHaveLength(
        1,
      );
    });
  });

  describe('replay protection (CH-254 review #3)', () => {
    it('rejects a signature whose timestamp is more than 300 s off, on POST and GET', async () => {
      const traceId = `tr-stale-${RUN}`;
      await topicWithChecks({
        status: 'REVIEW',
        checks: [{ kind: 'IMAGE', result: 'pending', traceId }],
      });
      for (const skew of [-301, 301]) {
        const post = await request(app.getHttpServer())
          .post(PATH)
          .query(signedQuery(TOKEN, skew))
          .send(wechatPush(traceId, 'pass'));
        expect(post.status).toBe(401);
        const get = await request(app.getHttpServer())
          .get(PATH)
          .query({ ...signedQuery(TOKEN, skew), echostr: 'echo-stale' });
        expect(get.status).toBe(401);
        expect(get.text).not.toContain('echo-stale');
      }
      expect(await checkResult(traceId)).toBe('pending');
      expect(warnings().filter((line) => line.reason === 'stale_timestamp')).toHaveLength(4);
    });

    it('answers 200 to a replayed signed request without processing it again', async () => {
      const traceId = `tr-replay-${RUN}`;
      const topicId = await topicWithChecks({
        status: 'REVIEW',
        checks: [{ kind: 'IMAGE', result: 'pending', traceId }],
      });
      const query = signedQuery();
      const first = await request(app.getHttpServer())
        .post(PATH)
        .query(query)
        .send(wechatPush(traceId, 'pass'));
      expect(first.status).toBe(200);
      expect(await checkResult(traceId)).toBe('pass');

      // Put the row back so a second processing would be visible.
      await prisma.contentSafetyCheck.update({
        where: { traceId },
        data: { result: 'pending', decidedAt: null },
      });
      await prisma.topic.update({ where: { id: topicId }, data: { safetyStatus: 'REVIEW' } });
      const replay = await request(app.getHttpServer())
        .post(PATH)
        .query(query)
        .send(wechatPush(traceId, 'pass'));
      expect(replay.status).toBe(200);
      expect(replay.body).toEqual({ ok: true });
      expect(await checkResult(traceId)).toBe('pending');
      expect(await topicStatus(topicId)).toBe('REVIEW');
    });

    it('processes one of two concurrent requests that share a signature but carry different trace ids', async () => {
      const traceA = `tr-race-a-${RUN}`;
      const traceB = `tr-race-b-${RUN}`;
      await topicWithChecks({
        status: 'REVIEW',
        checks: [{ kind: 'IMAGE', result: 'pending', traceId: traceA }],
      });
      await topicWithChecks({
        status: 'REVIEW',
        checks: [{ kind: 'IMAGE', result: 'pending', traceId: traceB }],
      });
      const query = signedQuery();
      const [a, b] = await Promise.all([
        request(app.getHttpServer()).post(PATH).query(query).send(wechatPush(traceA, 'pass')),
        request(app.getHttpServer()).post(PATH).query(query).send(wechatPush(traceB, 'pass')),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const results = [await checkResult(traceA), await checkResult(traceB)];
      expect(results.filter((result) => result === 'pass')).toHaveLength(1);
      expect(results.filter((result) => result === 'pending')).toHaveLength(1);
    });

    it('keeps the claim for 600 s after success and releases it after a 5xx', async () => {
      const redis = app.get<Redis>(REDIS_CLIENT);
      const traceId = `tr-claim-${RUN}`;
      await topicWithChecks({
        status: 'REVIEW',
        checks: [{ kind: 'IMAGE', result: 'pending', traceId }],
      });
      const failing = jest
        .spyOn(app.get(ContentSecurityService), 'handleMediaCallback')
        .mockRejectedValueOnce(new Error('database is down'));
      const query = signedQuery();
      const keyOf = () => callbackReplayKey({ ...query, signature: query.signature });
      const failed = await request(app.getHttpServer())
        .post(PATH)
        .query(query)
        .send(wechatPush(traceId, 'pass'));
      failing.mockRestore();
      expect(failed.status).toBe(500);
      expect(await redis.exists(keyOf())).toBe(0);
      expect(await checkResult(traceId)).toBe('pending');

      const retry = await request(app.getHttpServer())
        .post(PATH)
        .query(query)
        .send(wechatPush(traceId, 'pass'));
      expect(retry.status).toBe(200);
      expect(await checkResult(traceId)).toBe('pass');
      const ttl = await redis.ttl(keyOf());
      expect(ttl).toBeGreaterThan(590);
      expect(ttl).toBeLessThanOrEqual(600);
    });

    it('does not burn the nonce when processing fails, so WeChat can retry', async () => {
      const query = signedQuery();
      const missing = await request(app.getHttpServer())
        .post(PATH)
        .query(query)
        .send(wechatPush(`tr-not-yet-${RUN}`, 'pass'));
      expect(missing.status).toBe(404);
      const traceId = `tr-not-yet-${RUN}`;
      await topicWithChecks({
        status: 'REVIEW',
        checks: [{ kind: 'IMAGE', result: 'pending', traceId }],
      });
      const retry = await request(app.getHttpServer())
        .post(PATH)
        .query(query)
        .send(wechatPush(traceId, 'pass'));
      expect(retry.status).toBe(200);
      expect(await checkResult(traceId)).toBe('pass');
    });

    it('answers 404 to a failed result for an unknown trace id and reports nothing', async () => {
      const response = await request(app.getHttpServer())
        .post(PATH)
        .query(signedQuery())
        .send({
          ...wechatPush(`tr-unknown-1008-${RUN}`, 'pass'),
          errcode: -1008,
          result: undefined,
        });
      expect(response.status).toBe(404);
      expect(Sentry.captureMessage).not.toHaveBeenCalled();
      expect(warnings().filter((line) => line.event === 'wechat_media_result_failed')).toHaveLength(
        0,
      );
    });

    it('fails closed with 503 when Redis is down, without touching the row', async () => {
      const traceId = `tr-redis-down-${RUN}`;
      await topicWithChecks({
        status: 'REVIEW',
        checks: [{ kind: 'IMAGE', result: 'pending', traceId }],
      });
      const previousHost = process.env.REDIS_HOST;
      const previousPort = process.env.REDIS_PORT;
      process.env.REDIS_HOST = '127.0.0.1';
      process.env.REDIS_PORT = '6390';
      let deadApp: INestApplication | undefined;
      try {
        deadApp = await createApp();
        await deadApp.init();
        const response = await request(deadApp.getHttpServer())
          .post(PATH)
          .query(signedQuery())
          .send(wechatPush(traceId, 'pass'));
        expect(response.status).toBe(503);
        expect(await checkResult(traceId)).toBe('pending');
      } finally {
        await deadApp?.close();
        if (previousHost === undefined) delete process.env.REDIS_HOST;
        else process.env.REDIS_HOST = previousHost;
        if (previousPort === undefined) delete process.env.REDIS_PORT;
        else process.env.REDIS_PORT = previousPort;
      }
    });
  });

  describe('parser errors', () => {
    it('answers 413 to an oversized body without echoing it', async () => {
      const response = await request(app.getHttpServer())
        .post(PATH)
        .query(signedQuery())
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ trace_id: BODY_MARKER, pad: 'x'.repeat(120 * 1024) }));
      expect(response.status).toBe(413);
      expect(response.body).toEqual({ statusCode: 413, message: expect.any(String) });
      expect(JSON.stringify(response.body)).not.toContain(BODY_MARKER);
    });

    it('answers 400 to malformed JSON without parser text', async () => {
      const response = await request(app.getHttpServer())
        .post(PATH)
        .query(signedQuery())
        .set('Content-Type', 'application/json')
        .send(`{"trace_id":"${BODY_MARKER}",}`);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ statusCode: 400, message: expect.any(String) });
      const text = JSON.stringify(response.body);
      expect(text).not.toContain(BODY_MARKER);
      expect(text).not.toMatch(/Unexpected|JSON\.parse|position|SyntaxError/i);
    });

    it('answers 400 to a signed body that is not a media-check push', async () => {
      const response = await request(app.getHttpServer())
        .post(PATH)
        .query(signedQuery())
        .send({ trace_id: '', note: BODY_MARKER });
      expect(response.status).toBe(400);
      expect(JSON.stringify(response.body)).not.toContain(BODY_MARKER);
    });
  });
});

describe('media submit failure through topics.create (CH-254 AC8-9, database state)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token = '';
  let userId = '';

  beforeAll(async () => {
    app = await createApp();
    await app.init();
    prisma = app.get(PrismaService);
    const register = await request(app.getHttpServer())
      .post('/trpc/auth.register')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', '198.51.100.254')
      .send({
        email: `media-${RUN}@cardhub.test`,
        username: `media${RUN}`.slice(0, 24),
        password: 'media-password',
      });
    expect(register.status).toBe(200);
    const data: unknown = register.body?.result?.data;
    if (!isRecord(data) || typeof data.token !== 'string' || !isRecord(data.user)) {
      throw new Error('expected { token, user }');
    }
    token = data.token;
    userId = String(data.user.id);
    await prisma.user.update({
      where: { id: userId },
      data: { wechatOpenid: `o-media-${RUN}`, miniappLastSeenAt: new Date() },
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('holds a topic with 1 of 3 failed submits in review, then unchecked once the others pass', async () => {
    const submits: string[] = [];
    const wechat: WechatSecCheckClient = {
      msgSecCheck: async () => ({ ok: true, suggest: 'pass' }),
      mediaCheckAsync: async ({ mediaUrl }) => {
        submits.push(mediaUrl);
        return mediaUrl.endsWith('b.png')
          ? { ok: false, reason: 'http', errcode: null }
          : { ok: true, traceId: `tr-${RUN}-${mediaUrl.slice(-5, -4)}` };
      },
    };
    app.get(ContentSecurityService).useTestHooks({
      env: () => ({
        ...readContentSecurityEnv(),
        appId: 'wx-test',
        appSecret: 'wx-secret',
        credentialsConfigured: true,
        testResult: null,
        testFault: null,
      }),
      wechat,
    });
    jest.mocked(Sentry.captureMessage).mockClear();

    const body = [
      'https://img.cardhub.test/a.png',
      'https://img.cardhub.test/b.png',
      'https://img.cardhub.test/c.png',
    ].join('\n');
    const created = await request(app.getHttpServer())
      .post('/trpc/forum.topics.create')
      .set('Content-Type', 'application/json')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Forwarded-For', '198.51.100.254')
      .send({ title: '三张图', body });
    expect(created.status).toBe(200);
    const slug: unknown = created.body?.result?.data?.slug;
    if (typeof slug !== 'string') throw new Error('expected a slug');

    const topic = await prisma.topic.findUniqueOrThrow({ where: { slug } });
    // a and c still wait for their callback, which outranks b's failure.
    expect(topic.safetyStatus).toBe('REVIEW');
    const images = await prisma.contentSafetyCheck.findMany({
      where: { targetType: 'TOPIC', targetId: topic.id, kind: 'IMAGE' },
      orderBy: { mediaUrl: 'asc' },
    });
    expect(
      images.map((row) => [row.result, row.traceId !== null, row.submitFailedAt !== null]),
    ).toEqual([
      ['pending', true, false],
      ['pending', false, true],
      ['pending', true, false],
    ]);
    expect(submits.filter((url) => url.endsWith('b.png'))).toHaveLength(2);
    expect(jest.mocked(Sentry.captureMessage)).toHaveBeenCalledTimes(1);

    const service = app.get(ContentSecurityService);
    await service.handleMediaCallback({ traceId: `tr-${RUN}-a`, suggest: 'pass' });
    await service.handleMediaCallback({ traceId: `tr-${RUN}-c`, suggest: 'pass' });
    expect((await prisma.topic.findUniqueOrThrow({ where: { slug } })).safetyStatus).toBe(
      'UNCHECKED',
    );

    const miniapp = await request(app.getHttpServer())
      .get(`/trpc/forum.topics.bySlug?input=${encodeURIComponent(JSON.stringify({ slug }))}`)
      .set('x-cardhub-surface', 'miniapp');
    expect(miniapp.status).toBe(404);
  });
});
