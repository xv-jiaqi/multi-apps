import type { INestApplication } from '@nestjs/common';
import { APP_ERROR_CODES } from '@repo/shared';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import { PrismaService } from '../src/modules/prisma/prisma.service';

const PASSWORD = 'banned-admin-password';
const MARK = `ba${Date.now().toString(36)}`;
let sequence = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resultData(body: unknown): Record<string, unknown> {
  if (!isRecord(body) || !isRecord(body.result) || !isRecord(body.result.data)) {
    throw new Error('expected a result object');
  }
  return body.result.data;
}

function readString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') throw new Error(`expected ${key}`);
  return value;
}

function errorData(body: unknown): Record<string, unknown> {
  if (!isRecord(body) || !isRecord(body.error) || !isRecord(body.error.data)) {
    throw new Error('expected an error');
  }
  return body.error.data;
}

function expectNoLeak(body: unknown): void {
  const serialized = JSON.stringify(body);
  expect(serialized).not.toMatch(/Prisma|prisma\.|node_modules|ZodError|at Object\.|Invocation/);
}

type Account = { id: string; email: string; username: string; token: string };

describe('banned admin authorization (item 29)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let previousNodeEnv: string | undefined;
  let activeAdmin: Account;
  let bannedAdmin: Account;
  let member: Account;
  let seriesSlug = '';
  let cardSlug = '';

  beforeAll(async () => {
    previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    app = await createApp();
    await app.init();
    await app.listen(0);
    prisma = app.get(PrismaService);

    activeAdmin = await register('baact');
    bannedAdmin = await register('baban');
    member = await register('bamem');
    await prisma.user.update({ where: { id: activeAdmin.id }, data: { role: 'admin' } });
    await prisma.user.update({
      where: { id: bannedAdmin.id },
      data: { role: 'admin', bannedAt: new Date(), tokenVersion: { increment: 1 } },
    });
    // CH-209 §1-1: a banned account can log in again with its password.
    const login = await post('auth.login', { identifier: bannedAdmin.email, password: PASSWORD });
    expect(login.status).toBe(200);
    bannedAdmin = { ...bannedAdmin, token: readString(resultData(login.body), 'token') };

    seriesSlug = `${MARK}-series`;
    cardSlug = `${MARK}-card`;
    const series = await prisma.series.create({ data: { slug: seriesSlug, title: '封禁系列' } });
    await prisma.card.create({ data: { slug: cardSlug, name: '封禁卡', seriesId: series.id } });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.series.deleteMany({ where: { slug: seriesSlug } });
    }
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    await app?.close();
  });

  function post(path: string, body: unknown, token?: string) {
    sequence += 1;
    const req = request(app.getHttpServer())
      .post(`/trpc/${path}`)
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', `203.0.113.${(sequence % 200) + 1}`);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  }

  function get(path: string, input?: unknown, token?: string) {
    sequence += 1;
    const req = request(app.getHttpServer())
      .get(`/trpc/${path}`)
      .set('X-Forwarded-For', `198.51.100.${(sequence % 200) + 1}`);
    if (input !== undefined) req.query({ input: JSON.stringify(input) });
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req;
  }

  async function register(label: string): Promise<Account> {
    sequence += 1;
    const suffix = `${Date.now().toString(36)}${sequence.toString(36)}`;
    const email = `${label}-${suffix}@cardhub.test`;
    const username = `${label}${suffix}`.replace(/[^a-z0-9]/gi, '').slice(0, 24);
    const response = await post('auth.register', { email, username, password: PASSWORD });
    expect(response.status).toBe(200);
    const data = resultData(response.body);
    const user = data.user;
    if (!isRecord(user)) throw new Error('expected a user');
    return { id: readString(user, 'id'), email, username, token: readString(data, 'token') };
  }

  async function memberTopic(): Promise<string> {
    const response = await post(
      'forum.topics.create',
      { title: '别人的话题', body: '正文' },
      member.token,
    );
    expect(response.status).toBe(200);
    return readString(resultData(response.body), 'id');
  }

  async function memberReply(): Promise<string> {
    const topicId = await memberTopic();
    const response = await post(
      'forum.replies.create',
      { topicId, body: '别人的回帖' },
      member.token,
    );
    expect(response.status).toBe(200);
    return readString(resultData(response.body), 'id');
  }

  async function memberComment(): Promise<string> {
    const response = await post(
      'comments.create',
      { cardSlug, content: '别人的评论' },
      member.token,
    );
    expect(response.status).toBe(200);
    return readString(resultData(response.body), 'id');
  }

  async function memberListing(): Promise<string> {
    const response = await post(
      'listings.publish',
      { cardSlug, kind: 'SELL', currency: 'CNY', contact: 'member-contact', imageUrls: [] },
      member.token,
    );
    expect(response.status).toBe(200);
    return readString(resultData(response.body), 'id');
  }

  async function ownTopic(token: string): Promise<string> {
    const response = await post(
      'forum.topics.create',
      { title: '自己的话题', body: '正文' },
      token,
    );
    expect(response.status).toBe(200);
    return readString(resultData(response.body), 'id');
  }

  it('lets a banned admin log in again (CH-209 §1-1) and keeps auth.me shape', async () => {
    const login = await post('auth.login', { identifier: bannedAdmin.email, password: PASSWORD });
    expect(login.status).toBe(200);
    const me = await get('auth.me', undefined, bannedAdmin.token);
    expect(me.status).toBe(200);
    const data = resultData(me.body);
    expect(data.role).toBe('admin');
    expect(typeof data.bannedAt).toBe('string');
  });

  describe('AC29-1: adminProcedure rejects a banned admin with FORBIDDEN + USER_BANNED', () => {
    const releaseId = '00000000-0000-4000-8000-0000000000ba';
    const calls: Array<{ method: 'get' | 'post'; path: string; input?: unknown }> = [
      { method: 'get', path: 'admin.releases.list', input: { limit: 1 } },
      { method: 'get', path: 'admin.releases.getById', input: { id: releaseId } },
      {
        method: 'post',
        path: 'admin.releases.create',
        input: { title: 'x', releaseDate: '2031-01-01' },
      },
      {
        method: 'post',
        path: 'admin.releases.update',
        input: { id: releaseId, title: 'x', releaseDate: '2031-01-01' },
      },
      { method: 'post', path: 'admin.releases.delete', input: { id: releaseId } },
      { method: 'get', path: 'admin.users.list', input: { limit: 1 } },
      { method: 'get', path: 'admin.audit.list', input: { limit: 1 } },
      { method: 'get', path: 'admin.series.list' },
      { method: 'get', path: 'admin.categories.list' },
      { method: 'get', path: 'admin.metrics', input: { from: '2026-12-01', to: '2026-12-02' } },
      { method: 'post', path: 'admin.users.ban', input: { userId: releaseId, reason: 'x' } },
    ];

    it.each(calls)('$path', async ({ method, path, input }) => {
      const response =
        method === 'get'
          ? await get(path, input, bannedAdmin.token)
          : await post(path, input, bannedAdmin.token);
      expect(response.status).toBe(403);
      expect(errorData(response.body)).toMatchObject({
        code: 'FORBIDDEN',
        appCode: APP_ERROR_CODES.USER_BANNED,
      });
      expectNoLeak(response.body);
    });

    it('still lets an active admin through adminProcedure', async () => {
      const response = await get('admin.releases.list', { limit: 1 }, activeAdmin.token);
      expect(response.status).toBe(200);
    });

    it('still answers FORBIDDEN (not USER_BANNED) for a non-admin member', async () => {
      const response = await get('admin.releases.list', { limit: 1 }, member.token);
      expect(response.status).toBe(403);
      expect(errorData(response.body).appCode).toBe(APP_ERROR_CODES.FORBIDDEN);
    });
  });

  describe('AC29-2: inline admin bypasses are off for a banned admin', () => {
    it('reports.list and reports.resolve refuse a banned admin', async () => {
      const list = await get('reports.list', { limit: 1 }, bannedAdmin.token);
      expect(list.status).toBe(403);
      expect(errorData(list.body).code).toBe('FORBIDDEN');
      expectNoLeak(list.body);
      const resolve = await post(
        'reports.resolve',
        { id: '00000000-0000-4000-8000-0000000000bb', action: 'MARK_RESOLVED' },
        bannedAdmin.token,
      );
      expect(resolve.status).toBe(403);
      expect(errorData(resolve.body).code).toBe('FORBIDDEN');
    });

    it('forum.topics.setPinned refuses a banned admin', async () => {
      const id = await memberTopic();
      const response = await post(
        'forum.topics.setPinned',
        { id, pinned: true },
        bannedAdmin.token,
      );
      expect(response.status).toBe(403);
      expect((await prisma.topic.findUniqueOrThrow({ where: { id } })).pinned).toBe(false);
    });

    it("cannot delete someone else's topic, reply, or comment, nor close their listing", async () => {
      const topicId = await memberTopic();
      const replyId = await memberReply();
      const commentId = await memberComment();
      const listingId = await memberListing();
      for (const [path, id] of [
        ['forum.topics.delete', topicId],
        ['forum.replies.delete', replyId],
        ['comments.delete', commentId],
        ['listings.close', listingId],
      ] as const) {
        const response = await post(path, { id }, bannedAdmin.token);
        expect(response.status).toBe(403);
        expect(errorData(response.body).code).toBe('FORBIDDEN');
        expectNoLeak(response.body);
      }
      expect(await prisma.topic.count({ where: { id: topicId } })).toBe(1);
      expect(await prisma.reply.count({ where: { id: replyId } })).toBe(1);
      expect(await prisma.comment.count({ where: { id: commentId } })).toBe(1);
      expect(
        (await prisma.listing.findUniqueOrThrow({ where: { id: listingId } })).status,
      ).not.toBe('CLOSED');
    });

    it('an active admin can still delete and close other people content', async () => {
      const topicId = await memberTopic();
      const commentId = await memberComment();
      const listingId = await memberListing();
      expect((await post('forum.topics.delete', { id: topicId }, activeAdmin.token)).status).toBe(
        200,
      );
      expect((await post('comments.delete', { id: commentId }, activeAdmin.token)).status).toBe(
        200,
      );
      expect((await post('listings.close', { id: listingId }, activeAdmin.token)).status).toBe(200);
    });

    it('still lets a banned admin manage their own content (CH-209 §1-1)', async () => {
      const topic = await prisma.topic.create({
        data: {
          slug: `${MARK}-own-${Date.now().toString(36)}`,
          title: '自己的话题',
          body: '正文',
          userId: bannedAdmin.id,
        },
      });
      const comment = await prisma.comment.create({
        data: {
          content: '自己的评论',
          userId: bannedAdmin.id,
          cardId: (await prisma.card.findUniqueOrThrow({ where: { slug: cardSlug } })).id,
        },
      });
      const reply = await prisma.reply.create({
        data: { body: '自己的回帖', userId: bannedAdmin.id, topicId: await memberTopic() },
      });
      const listing = await prisma.listing.create({
        data: {
          kind: 'SELL',
          currency: 'CNY',
          userId: bannedAdmin.id,
          cardSlug,
          contact: 'own-contact',
        },
      });
      expect((await post('forum.replies.delete', { id: reply.id }, bannedAdmin.token)).status).toBe(
        200,
      );
      expect((await post('forum.topics.delete', { id: topic.id }, bannedAdmin.token)).status).toBe(
        200,
      );
      expect((await post('comments.delete', { id: comment.id }, bannedAdmin.token)).status).toBe(
        200,
      );
      expect((await post('listings.close', { id: listing.id }, bannedAdmin.token)).status).toBe(
        200,
      );
      expect(
        await prisma.auditLog.count({
          where: { targetId: { in: [topic.id, comment.id, reply.id, listing.id] } },
        }),
      ).toBe(0);
    });

    it('uploads.createPresignedPut refuses card and series purposes for a banned admin', async () => {
      for (const purpose of ['card', 'series']) {
        const response = await post(
          'uploads.createPresignedPut',
          { purpose, contentType: 'image/png', size: 1024 },
          bannedAdmin.token,
        );
        expect(response.status).toBe(403);
        expect(errorData(response.body).appCode).toBe(APP_ERROR_CODES.USER_BANNED);
      }
    });
  });
});
