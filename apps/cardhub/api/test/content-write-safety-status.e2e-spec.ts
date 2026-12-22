// Content-write responses and notifications follow the status the row ends up with.
//
// Every write entry point creates the row, then runs contentSecurity.finalizeWrite, which may
// move the status (all image submissions failed: REVIEW -> UNCHECKED). The response and the @ /
// reply notification must use that final status, not the one the row was created with.
//
// Asserted through what a caller can observe: the mutation response, the next read by the
// author, and the recipient's notifications. Only the WeChat client is replaced.
jest.mock('@sentry/node', () => {
  const actual = jest.requireActual('@sentry/node');
  return { ...actual, captureMessage: jest.fn(() => 'event-id') };
});

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import { readContentSecurityEnv } from '../src/config/content-security-env';
import { ContentSecurityService } from '../src/modules/content-security/content-security.service';
import type { WechatSecCheckClient } from '../src/modules/content-security/wechat-sec-check.client';
import { PrismaService } from '../src/modules/prisma/prisma.service';

const RUN = Date.now().toString(36);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resultPayload(body: unknown): unknown {
  if (!isRecord(body) || !isRecord(body.result)) {
    throw new Error('expected a tRPC result, got ' + JSON.stringify(body));
  }
  return body.result.data;
}

function resultData(body: unknown): Record<string, unknown> {
  const data = resultPayload(body);
  if (!isRecord(data))
    throw new Error('expected a tRPC result object, got ' + JSON.stringify(body));
  return data;
}

type Account = { token: string; id: string; username: string };

describe('content writes report the final safetyStatus (backlog 18)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let seq = 0;
  let ipSeq = 0;
  let cardSlug = '';

  function nextIp() {
    ipSeq += 1;
    return '198.51.100.' + ((ipSeq % 200) + 10);
  }

  async function register(label: string): Promise<Account> {
    seq += 1;
    const username = ('u' + label + RUN + seq).slice(0, 24);
    const res = await request(app.getHttpServer())
      .post('/trpc/auth.register')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', nextIp())
      .send({ email: username + '@cardhub.test', username, password: 'media-password' });
    expect(res.status).toBe(200);
    const data = resultData(res.body);
    if (typeof data.token !== 'string' || !isRecord(data.user)) throw new Error('register');
    const id = String(data.user.id);
    // A recent miniapp visit and an openid make the author's images eligible for submission.
    await prisma.user.update({
      where: { id },
      data: { wechatOpenid: 'o-' + username, miniappLastSeenAt: new Date() },
    });
    return { token: data.token, id, username };
  }

  async function post(account: Account, path: string, input: unknown) {
    const res = await request(app.getHttpServer())
      .post('/trpc/' + path)
      .set('Content-Type', 'application/json')
      .set('Authorization', 'Bearer ' + account.token)
      .set('X-Forwarded-For', nextIp())
      .send(JSON.stringify(input));
    expect(res.status).toBe(200);
    return resultData(res.body);
  }

  async function getPayload(account: Account | null, path: string, input: unknown) {
    let req = request(app.getHttpServer()).get(
      '/trpc/' + path + '?input=' + encodeURIComponent(JSON.stringify(input)),
    );
    if (account) req = req.set('Authorization', 'Bearer ' + account.token);
    const res = await req;
    expect(res.status).toBe(200);
    return resultPayload(res.body);
  }

  async function authorReadsTopic(account: Account, slug: string) {
    const data = await getPayload(account, 'forum.topics.bySlug', { slug });
    if (!isRecord(data)) throw new Error('bySlug');
    const replies = Array.isArray(data.replies) ? data.replies : [];
    return { safetyStatus: data.safetyStatus, replies: replies.filter(isRecord) };
  }

  function notificationCount(userId: string) {
    return prisma.notification.count({ where: { userId } });
  }

  /** Image URLs containing failUrlPart fail to submit; every other image is accepted. */
  function useWechat(failUrlPart: string) {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: async () => ({ ok: true, suggest: 'pass' }),
      mediaCheckAsync: async ({ mediaUrl }) =>
        mediaUrl.includes(failUrlPart)
          ? { ok: false, reason: 'http', errcode: null }
          : { ok: true, traceId: 'tr-' + RUN + '-' + Math.random().toString(36).slice(2) },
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
  }

  const img = (name: string) => '![x](https://img.cardhub.test/' + name + '.png)';

  beforeAll(async () => {
    app = await createApp();
    await app.init();
    prisma = app.get(PrismaService);
    const series = await prisma.series.create({
      data: { slug: 'cwss-series-' + RUN, title: '内容写入状态系列' },
    });
    cardSlug = 'cwss-card-' + RUN;
    await prisma.card.create({
      data: { slug: cardSlug, name: '内容写入状态卡', seriesId: series.id },
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('topics.create', () => {
    it('one image whose submission fails: response, author read and database agree on unchecked', async () => {
      useWechat('fail');
      const author = await register('a');
      const created = await post(author, 'forum.topics.create', {
        title: '一张图失败',
        body: img('fail-1'),
      });
      const slug = String(created.slug);
      const row = await prisma.topic.findUniqueOrThrow({ where: { slug } });
      const read = await authorReadsTopic(author, slug);
      const failedSubmissions = await prisma.contentSafetyCheck.count({
        where: {
          targetType: 'TOPIC',
          targetId: row.id,
          kind: 'IMAGE',
          submitFailedAt: { not: null },
        },
      });
      expect(failedSubmissions).toBe(1);
      expect(row.safetyStatus).toBe('UNCHECKED');
      expect(read.safetyStatus).toBe('unchecked');
      expect(created.safetyStatus).toBe('unchecked');
    });

    it('two images, one fails and one awaits its callback: still review everywhere', async () => {
      useWechat('fail');
      const author = await register('b');
      const created = await post(author, 'forum.topics.create', {
        title: '两张图',
        body: img('fail-2') + '\n' + img('ok-2'),
      });
      const read = await authorReadsTopic(author, String(created.slug));
      expect(created.safetyStatus).toBe('review');
      expect(read.safetyStatus).toBe('review');
    });

    it('every image accepted: review in the response and in the author read', async () => {
      useWechat('fail');
      const author = await register('c');
      const created = await post(author, 'forum.topics.create', {
        title: '图都成功',
        body: img('ok-3'),
      });
      const read = await authorReadsTopic(author, String(created.slug));
      expect(created.safetyStatus).toBe('review');
      expect(read.safetyStatus).toBe('review');
    });

    it('all submissions failed: the mentioned user is notified (the topic is public on web)', async () => {
      useWechat('fail');
      const author = await register('d');
      const mentioned = await register('m');
      const before = await notificationCount(mentioned.id);
      const created = await post(author, 'forum.topics.create', {
        title: '失败且@人',
        body: '@' + mentioned.username + ' ' + img('fail-4'),
      });
      const row = await prisma.topic.findUniqueOrThrow({ where: { slug: String(created.slug) } });
      expect(row.safetyStatus).toBe('UNCHECKED');
      expect((await notificationCount(mentioned.id)) - before).toBe(1);
    });

    it('images accepted and awaiting review: the mentioned user gets no notification', async () => {
      useWechat('fail');
      const author = await register('e');
      const mentioned = await register('n');
      const before = await notificationCount(mentioned.id);
      const created = await post(author, 'forum.topics.create', {
        title: '成功且@人',
        body: '@' + mentioned.username + ' ' + img('ok-5'),
      });
      const row = await prisma.topic.findUniqueOrThrow({ where: { slug: String(created.slug) } });
      expect(row.safetyStatus).toBe('REVIEW');
      expect((await notificationCount(mentioned.id)) - before).toBe(0);
    });
  });

  describe('replies.create', () => {
    it('one image whose submission fails: response matches the reply the topic shows', async () => {
      useWechat('fail');
      const author = await register('f');
      const replier = await register('g');
      const topic = await post(author, 'forum.topics.create', {
        title: '普通话题',
        body: '没有图',
      });
      const created = await post(replier, 'forum.replies.create', {
        topicId: topic.id,
        body: img('fail-6'),
      });
      const read = await authorReadsTopic(author, String(topic.slug));
      const reply = read.replies.find((r) => r.id === created.id);
      expect(reply?.safetyStatus).toBe('unchecked');
      expect(created.safetyStatus).toBe('unchecked');
    });

    it('all submissions failed: the topic author is notified of the reply', async () => {
      useWechat('fail');
      const author = await register('h');
      const replier = await register('i');
      const topic = await post(author, 'forum.topics.create', { title: '等回复', body: '没有图' });
      const before = await notificationCount(author.id);
      await post(replier, 'forum.replies.create', { topicId: topic.id, body: img('fail-7') });
      expect((await notificationCount(author.id)) - before).toBe(1);
    });

    it('images accepted and awaiting review: the topic author gets no notification', async () => {
      useWechat('fail');
      const author = await register('j');
      const replier = await register('k');
      const topic = await post(author, 'forum.topics.create', {
        title: '等回复二',
        body: '没有图',
      });
      const before = await notificationCount(author.id);
      const created = await post(replier, 'forum.replies.create', {
        topicId: topic.id,
        body: img('ok-8'),
      });
      expect(created.safetyStatus).toBe('review');
      expect((await notificationCount(author.id)) - before).toBe(0);
    });
  });

  describe('topics.update', () => {
    it('a text-only topic edited to one failing image: response matches the author read', async () => {
      useWechat('fail');
      const author = await register('l');
      const topic = await post(author, 'forum.topics.create', { title: '先没图', body: '没有图' });
      expect(topic.safetyStatus).toBe('pass');
      const updated = await post(author, 'forum.topics.update', {
        id: topic.id,
        title: '后来有图',
        body: img('fail-9'),
      });
      const read = await authorReadsTopic(author, String(topic.slug));
      expect(read.safetyStatus).toBe('unchecked');
      expect(updated.safetyStatus).toBe('unchecked');
    });

    it('an edit never lowers REVIEW: a failing new image keeps review in response and database', async () => {
      useWechat('fail');
      const author = await register('o');
      const topic = await post(author, 'forum.topics.create', {
        title: '先有图',
        body: img('ok-10'),
      });
      expect(topic.safetyStatus).toBe('review');
      const updated = await post(author, 'forum.topics.update', {
        id: topic.id,
        title: '改成失败图',
        body: img('fail-10'),
      });
      const row = await prisma.topic.findUniqueOrThrow({ where: { slug: String(topic.slug) } });
      expect(row.safetyStatus).toBe('REVIEW');
      expect(updated.safetyStatus).toBe('review');
    });
  });

  describe('comments.create', () => {
    it('no image: unchanged, the response is pass', async () => {
      useWechat('fail');
      const author = await register('p');
      const created = await post(author, 'comments.create', { cardSlug, content: '没有图的评论' });
      expect(created.safetyStatus).toBe('pass');
    });

    it('all submissions failed, the mentioned user is notified and the response matches the list', async () => {
      useWechat('fail');
      const author = await register('q');
      const mentioned = await register('r');
      const before = await notificationCount(mentioned.id);
      const created = await post(author, 'comments.create', {
        cardSlug,
        content: '@' + mentioned.username + ' ' + img('fail-11'),
      });
      const row = await prisma.comment.findUniqueOrThrow({ where: { id: String(created.id) } });
      const list = await getPayload(author, 'comments.listForCard', { cardSlug });
      const listed = (Array.isArray(list) ? list : [])
        .filter(isRecord)
        .find((c) => c.id === created.id);
      expect(row.safetyStatus).toBe('UNCHECKED');
      expect(listed?.safetyStatus).toBe('unchecked');
      expect(created.safetyStatus).toBe('unchecked');
      expect((await notificationCount(mentioned.id)) - before).toBe(1);
    });

    it('images accepted and awaiting review: review in the response, no notification', async () => {
      useWechat('fail');
      const author = await register('s');
      const mentioned = await register('t');
      const before = await notificationCount(mentioned.id);
      const created = await post(author, 'comments.create', {
        cardSlug,
        content: '@' + mentioned.username + ' ' + img('ok-12'),
      });
      expect(created.safetyStatus).toBe('review');
      expect((await notificationCount(mentioned.id)) - before).toBe(0);
    });
  });

  describe('listings.publish', () => {
    const publishInput = (imageUrls: string[]) => ({
      cardSlug,
      kind: 'SELL',
      currency: 'CNY',
      contact: 'wx-' + RUN,
      note: '内容写入状态',
      imageUrls,
    });

    it('one image whose submission fails: response matches the database', async () => {
      useWechat('fail');
      const seller = await register('u');
      const created = await post(
        seller,
        'listings.publish',
        publishInput(['https://img.cardhub.test/fail-13.png']),
      );
      const row = await prisma.listing.findUniqueOrThrow({ where: { id: String(created.id) } });
      expect(row.safetyStatus).toBe('UNCHECKED');
      expect(created.safetyStatus).toBe('unchecked');
    });

    it('image accepted and awaiting review: review in the response and the database', async () => {
      useWechat('fail');
      const seller = await register('v');
      const created = await post(
        seller,
        'listings.publish',
        publishInput(['https://img.cardhub.test/ok-14.png']),
      );
      const row = await prisma.listing.findUniqueOrThrow({ where: { id: String(created.id) } });
      expect(row.safetyStatus).toBe('REVIEW');
      expect(created.safetyStatus).toBe('review');
    });
  });
});
