import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { QueryClient } from '@tanstack/react-query';
import { createTRPCClient, httpBatchLink } from '@trpc/client';
import { createTRPCQueryUtils } from '@trpc/react-query';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import type { AppRouter } from '../src/trpc/trpc.service';

/**
 * Batch J, backlog item 48: a topic's replyCount must equal the number of
 * replies the current viewer can see in the reply list.
 * - other users and anonymous viewers: RISKY replies are not counted;
 * - the reply's own author (web): their own blocked reply is counted, like
 *   the placeholder they see.
 * Checked on the topic page (forum.topics.bySlug), the forum list
 * (forum.topics.list) and "my" topics (users.myTopics).
 */

let sequence = 0;
const RUN = Date.now().toString(36);

function nextIdentity(label: string) {
  sequence += 1;
  const suffix = RUN + sequence.toString(36);
  return {
    email: label + '-' + suffix + '@cardhub.test',
    username: (label + suffix).replace(/[^a-z0-9]/gi, '').slice(0, 24),
    ip: '198.51.100.' + ((sequence % 200) + 1),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type Who = { token?: string; surfaceHeader?: string };

describe('batch J reply count equals visible replies', () => {
  jest.setTimeout(120_000);

  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl = '';
  // topicAuthor owns the topics; replyAuthor wrote the RISKY reply on topic B;
  // other is a third signed-in user.
  const topicAuthor = { token: '', id: '' };
  const replyAuthor = { token: '', id: '' };
  const other = { token: '', id: '' };
  const topicB = { id: '', slug: '' };
  const topicOwn = { id: '', slug: '' };
  const mark = 'bj48-' + RUN;

  async function register(identity: ReturnType<typeof nextIdentity>) {
    const response = await request(app.getHttpServer())
      .post('/trpc/auth.register')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ email: identity.email, username: identity.username, password: 'batchj-password' });
    expect(response.status).toBe(200);
    const body: unknown = response.body;
    if (!isRecord(body) || !isRecord(body.result) || !isRecord(body.result.data)) {
      throw new Error('expected { token, user }');
    }
    const data = body.result.data;
    if (
      typeof data.token !== 'string' ||
      !isRecord(data.user) ||
      typeof data.user.id !== 'string'
    ) {
      throw new Error('expected { token, user }');
    }
    return { token: data.token, id: data.user.id };
  }

  async function call(path: string, input: unknown, who: Who = {}): Promise<unknown> {
    let req = request(app.getHttpServer())
      .get('/trpc/' + path + '?input=' + encodeURIComponent(JSON.stringify(input)))
      .set('X-Forwarded-For', '203.0.113.148');
    if (who.token) req = req.set('Authorization', 'Bearer ' + who.token);
    if (who.surfaceHeader) req = req.set('x-cardhub-surface', who.surfaceHeader);
    const response = await req;
    expect(response.status).toBe(200);
    const body: unknown = response.body;
    if (!isRecord(body) || !isRecord(body.result)) throw new Error('expected result: ' + path);
    return body.result.data;
  }

  function record(value: unknown): Record<string, unknown> {
    if (!isRecord(value)) throw new Error('expected an object');
    return value;
  }

  function items(value: unknown): Array<Record<string, unknown>> {
    const data = record(value);
    if (!Array.isArray(data.items)) throw new Error('expected items');
    return data.items.filter(isRecord);
  }

  async function bySlugCount(slug: string, who: Who) {
    return record(await call('forum.topics.bySlug', { slug }, who)).replyCount;
  }

  async function listCount(slug: string, who: Who) {
    const page = await call('forum.topics.list', { limit: 50 }, who);
    const row = items(page).find((item) => item.slug === slug);
    if (!row) throw new Error('topic not in forum list: ' + slug);
    return row.replyCount;
  }

  async function myTopicsCount(slug: string, who: Who) {
    const page = await call('users.myTopics', { limit: 50 }, who);
    const row = items(page).find((item) => item.slug === slug);
    if (!row) throw new Error('topic not in myTopics: ' + slug);
    return row.replyCount;
  }

  async function visibleReplies(topicId: string, who: Who) {
    return items(await call('forum.replies.list', { topicId, limit: 50 }, who)).length;
  }

  beforeAll(async () => {
    app = await createApp();
    await app.init();
    await app.listen(0);
    prisma = app.get(PrismaService);
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = 'http://127.0.0.1:' + address.port;
    Object.assign(topicAuthor, await register(nextIdentity('bja')));
    Object.assign(replyAuthor, await register(nextIdentity('bjr')));
    Object.assign(other, await register(nextIdentity('bjo')));

    // Topic B: 1 visible reply by the topic author + 1 RISKY reply by replyAuthor.
    const b = await prisma.topic.create({
      data: {
        slug: mark + '-b',
        title: 'batch J topic B ' + mark,
        body: 'body',
        userId: topicAuthor.id,
        safetyStatus: 'PASS',
      },
    });
    Object.assign(topicB, { id: b.id, slug: b.slug });
    await prisma.reply.create({
      data: { topicId: b.id, userId: topicAuthor.id, body: 'visible reply', safetyStatus: 'PASS' },
    });
    await prisma.reply.create({
      data: { topicId: b.id, userId: replyAuthor.id, body: 'blocked reply', safetyStatus: 'RISKY' },
    });

    // Topic owned by topicAuthor with the author's own RISKY reply.
    const own = await prisma.topic.create({
      data: {
        slug: mark + '-own',
        title: 'batch J own ' + mark,
        body: 'body',
        userId: topicAuthor.id,
        safetyStatus: 'PASS',
      },
    });
    Object.assign(topicOwn, { id: own.id, slug: own.slug });
    await prisma.reply.create({
      data: {
        topicId: own.id,
        userId: topicAuthor.id,
        body: 'visible reply',
        safetyStatus: 'PASS',
      },
    });
    await prisma.reply.create({
      data: {
        topicId: own.id,
        userId: topicAuthor.id,
        body: 'own blocked reply',
        safetyStatus: 'RISKY',
      },
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('topic B: 1 visible reply + 1 RISKY reply by another user', () => {
    it.each([
      ['other user', () => ({ token: other.token }), 1],
      ['anonymous', () => ({}), 1],
      ['topic author (not the reply author)', () => ({ token: topicAuthor.token }), 1],
      ['reply author', () => ({ token: replyAuthor.token }), 2],
    ] as const)('%s: bySlug replyCount is %i and equals forum.replies.list', async (_l, who, n) => {
      expect(await bySlugCount(topicB.slug, who())).toBe(n);
      expect(await bySlugCount(topicB.slug, who())).toBe(await visibleReplies(topicB.id, who()));
    });

    it.each([
      ['other user', () => ({ token: other.token }), 1],
      ['anonymous', () => ({}), 1],
      ['topic author (not the reply author)', () => ({ token: topicAuthor.token }), 1],
      ['reply author', () => ({ token: replyAuthor.token }), 2],
    ] as const)(
      '%s: forum list replyCount is %i and equals forum.replies.list',
      async (_l, who, n) => {
        expect(await listCount(topicB.slug, who())).toBe(n);
        expect(await listCount(topicB.slug, who())).toBe(await visibleReplies(topicB.id, who()));
      },
    );

    it('topic author: myTopics replyCount is 1 and equals forum.replies.list', async () => {
      const who = { token: topicAuthor.token };
      expect(await myTopicsCount(topicB.slug, who)).toBe(1);
      expect(await myTopicsCount(topicB.slug, who)).toBe(await visibleReplies(topicB.id, who));
    });
  });

  describe('topic with the topic author own RISKY reply', () => {
    it.each([
      ['other user', () => ({ token: other.token }), 1],
      ['anonymous', () => ({}), 1],
      ['topic author', () => ({ token: topicAuthor.token }), 2],
    ] as const)('%s: bySlug and forum list replyCount are %i', async (_l, who, n) => {
      expect(await bySlugCount(topicOwn.slug, who())).toBe(n);
      expect(await listCount(topicOwn.slug, who())).toBe(n);
      expect(await bySlugCount(topicOwn.slug, who())).toBe(
        await visibleReplies(topicOwn.id, who()),
      );
    });

    it('topic author: myTopics counts their own blocked reply', async () => {
      const who = { token: topicAuthor.token };
      expect(await myTopicsCount(topicOwn.slug, who)).toBe(2);
      expect(await myTopicsCount(topicOwn.slug, who)).toBe(await visibleReplies(topicOwn.id, who));
    });

    it('miniapp: the author does not see their blocked reply, so it is not counted', async () => {
      const who = { token: topicAuthor.token, surfaceHeader: 'miniapp' };
      const listed = await visibleReplies(topicOwn.id, who);
      expect(await bySlugCount(topicOwn.slug, who)).toBe(listed);
      expect(await listCount(topicOwn.slug, who)).toBe(listed);
    });
  });

  it('real tRPC client over HTTP: infinite forum.topics.list agrees with replies.list', async () => {
    const client = createTRPCClient<AppRouter>({
      links: [httpBatchLink({ url: baseUrl + '/trpc' })],
    });
    const utils = createTRPCQueryUtils({ client, queryClient: new QueryClient() });
    const data = await utils.forum.topics.list.fetchInfinite(
      { limit: 5 },
      { pages: 3, getNextPageParam: (lastPage) => lastPage.nextCursor },
    );
    const rows = data.pages.flatMap((page) => page.items);
    const row = rows.find((item) => item.slug === topicB.slug);
    expect(row?.replyCount).toBe(1);
    const replies = await client.forum.replies.list.query({ topicId: topicB.id, limit: 50 });
    expect(row?.replyCount).toBe(replies.items.length);
  });

  describe('forum list count uses an aggregate query, not one query per topic', () => {
    const replyQueries: string[] = [];
    let counting = false;

    beforeAll(async () => {
      // Count SQL statements that read the replies table while a list runs.
      const { PrismaClient } = await import('@prisma/client');
      void PrismaClient;
    });

    async function countReplyQueries(topicCount: number): Promise<number> {
      const tag = mark + '-n' + topicCount;
      for (let i = 0; i < topicCount; i += 1) {
        const t = await prisma.topic.create({
          data: {
            slug: tag + '-' + i,
            title: tag + ' ' + i,
            body: 'body',
            userId: topicAuthor.id,
            safetyStatus: 'PASS',
          },
        });
        await prisma.reply.create({
          data: { topicId: t.id, userId: other.id, body: 'r', safetyStatus: 'PASS' },
        });
      }
      replyQueries.length = 0;
      counting = true;
      await call('forum.topics.list', { limit: 50 });
      counting = false;
      return replyQueries.length;
    }

    it('query count does not grow with the number of topics', async () => {
      void counting;
      // Prisma query events are not exposed by PrismaService; count calls on
      // the reply delegate instead, which catches per-topic count/findMany.
      const methods = ['count', 'groupBy', 'findMany', 'aggregate'] as const;
      const spies = methods.map((name) => {
        const delegate = prisma.reply;
        const original = delegate[name].bind(delegate);
        return jest.spyOn(delegate, name).mockImplementation(((args: unknown) => {
          replyQueries.push(name);
          return original(args as never);
        }) as never);
      });
      try {
        const few = await countReplyQueries(3);
        const many = await countReplyQueries(12);
        console.log('batch J forum list reply queries: 3 topics=' + few + ', 12 topics=' + many);
        expect(many).toBeLessThanOrEqual(few);
        expect(many).toBeLessThanOrEqual(2);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });
  });
});
