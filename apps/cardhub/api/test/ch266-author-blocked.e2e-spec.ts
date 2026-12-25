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
 * CH-266 §8: the author sees why their own blocked topic / reply was blocked,
 * and their own blocked replies show up as 'blocked' placeholders on web.
 * §8-3: nobody else may tell a blocked topic from a missing one.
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

const RISKY_TITLE = 'CH266拦截标题原文';
const RISKY_BODY = 'CH266拦截正文原文';
const RISKY_REPLY_OWN = 'CH266拦截回帖原文甲';
const RISKY_REPLY_OTHER = 'CH266拦截回帖原文乙';

type Raw = { status: number; headers: Record<string, string>; text: string; ms: number };

/** Headers that differ per response by construction, not by what was asked. */
const VOLATILE_HEADERS = new Set(['date', 'x-request-id', 'server-timing']);

function comparableHeaders(headers: Record<string, string>) {
  return Object.entries(headers)
    .filter(([name]) => !VOLATILE_HEADERS.has(name.toLowerCase()))
    .sort(([a], [b]) => a.localeCompare(b));
}

/** Drop 'path' (echoes the requested procedure only) from a tRPC error body. */
function errorBodyWithoutPath(text: string): string {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || !isRecord(parsed.error)) return text;
  const rest = Object.fromEntries(Object.entries(parsed.error).filter(([key]) => key !== 'path'));
  return JSON.stringify({ ...parsed, error: rest });
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

describe('CH-266 author blocked state on forum reads', () => {
  jest.setTimeout(120_000);

  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl = '';
  const author = { token: '', id: '' };
  const other = { token: '', id: '' };
  const topics = { text: '', image: '', both: '', none: '', open: '', openId: '' };
  const replies = { first: '', ownBlocked: '', otherBlocked: '', last: '' };

  async function register(identity: ReturnType<typeof nextIdentity>) {
    const response = await request(app.getHttpServer())
      .post('/trpc/auth.register')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ email: identity.email, username: identity.username, password: 'ch266-password' });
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

  async function rawGet(
    path: string,
    input: unknown,
    options: { token?: string; surfaceHeader?: string } = {},
  ): Promise<Raw> {
    const headers: Record<string, string> = { 'x-forwarded-for': '203.0.113.166' };
    if (options.token) headers.authorization = 'Bearer ' + options.token;
    if (options.surfaceHeader) headers['x-cardhub-surface'] = options.surfaceHeader;
    const started = performance.now();
    const response = await fetch(
      baseUrl + '/trpc/' + path + '?input=' + encodeURIComponent(JSON.stringify(input)),
      { headers },
    );
    const text = await response.text();
    const ms = performance.now() - started;
    const out: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      out[name] = value;
    });
    return { status: response.status, headers: out, text, ms };
  }

  function dataOf(raw: Raw): Record<string, unknown> {
    const parsed: unknown = JSON.parse(raw.text);
    if (!isRecord(parsed) || !isRecord(parsed.result) || !isRecord(parsed.result.data)) {
      throw new Error('expected a tRPC result: ' + raw.text);
    }
    return parsed.result.data;
  }

  function itemsOf(raw: Raw): Array<Record<string, unknown>> {
    const data = dataOf(raw);
    if (!Array.isArray(data.items)) throw new Error('expected items');
    return data.items.filter(isRecord);
  }

  async function addCheck(args: {
    targetType: 'TOPIC' | 'REPLY';
    targetId: string;
    kind: 'TEXT' | 'IMAGE';
    result: string;
  }) {
    await prisma.contentSafetyCheck.create({
      data: {
        actorId: author.id,
        actorUsername: 'ch266',
        targetType: args.targetType,
        targetId: args.targetId,
        kind: args.kind,
        excerpt: 'x',
        result: args.result,
      },
    });
  }

  beforeAll(async () => {
    app = await createApp();
    await app.init();
    await app.listen(0);
    prisma = app.get(PrismaService);
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = 'http://127.0.0.1:' + address.port;
    Object.assign(author, await register(nextIdentity('c2a')));
    Object.assign(other, await register(nextIdentity('c2o')));

    const make = async (label: string, safetyStatus: 'PASS' | 'RISKY') =>
      prisma.topic.create({
        data: {
          slug: 'ch266-' + label + '-' + RUN,
          title: safetyStatus === 'RISKY' ? RISKY_TITLE : 'CH266 正常话题',
          body: safetyStatus === 'RISKY' ? RISKY_BODY : 'CH266 正常正文',
          userId: author.id,
          safetyStatus,
        },
      });
    const text = await make('text', 'RISKY');
    const image = await make('image', 'RISKY');
    const both = await make('both', 'RISKY');
    const none = await make('none', 'RISKY');
    const open = await make('open', 'PASS');
    Object.assign(topics, {
      text: text.slug,
      image: image.slug,
      both: both.slug,
      none: none.slug,
      open: open.slug,
      openId: open.id,
    });
    await addCheck({ targetType: 'TOPIC', targetId: text.id, kind: 'TEXT', result: 'risky' });
    await addCheck({ targetType: 'TOPIC', targetId: text.id, kind: 'IMAGE', result: 'pass' });
    await addCheck({ targetType: 'TOPIC', targetId: image.id, kind: 'IMAGE', result: 'risky' });
    await addCheck({ targetType: 'TOPIC', targetId: image.id, kind: 'TEXT', result: 'pass' });
    await addCheck({ targetType: 'TOPIC', targetId: both.id, kind: 'TEXT', result: 'risky' });
    await addCheck({ targetType: 'TOPIC', targetId: both.id, kind: 'IMAGE', result: 'risky' });
    await addCheck({ targetType: 'TOPIC', targetId: both.id, kind: 'IMAGE', result: 'risky' });

    const base = Date.now() - 60_000;
    const addReply = async (
      userId: string,
      body: string,
      safetyStatus: 'PASS' | 'RISKY',
      offset: number,
    ) =>
      (
        await prisma.reply.create({
          data: {
            topicId: open.id,
            userId,
            body,
            safetyStatus,
            createdAt: new Date(base + offset * 1000),
          },
        })
      ).id;
    replies.first = await addReply(other.id, 'CH266 第一条回帖', 'PASS', 1);
    replies.ownBlocked = await addReply(author.id, RISKY_REPLY_OWN, 'RISKY', 2);
    replies.otherBlocked = await addReply(other.id, RISKY_REPLY_OTHER, 'RISKY', 3);
    for (let i = 0; i < 22; i += 1) {
      replies.last = await addReply(other.id, 'CH266 后续回帖 ' + i, 'PASS', 4 + i);
    }
    await addCheck({
      targetType: 'REPLY',
      targetId: replies.ownBlocked,
      kind: 'IMAGE',
      result: 'risky',
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('forum.topics.bySlug blockedReason', () => {
    it.each([
      ['text', 'text'],
      ['image', 'image'],
      ['both', 'text_and_image'],
      ['none', null],
    ] as const)('tells the author the reason for a %s block', async (key, reason) => {
      const raw = await rawGet(
        'forum.topics.bySlug',
        { slug: topics[key] },
        { token: author.token },
      );
      expect(raw.status).toBe(200);
      const data = dataOf(raw);
      expect(data.safetyStatus).toBe('blocked');
      expect(data.blockedReason).toBe(reason);
      expect(data.title).toBe('');
      expect(raw.text).not.toContain(RISKY_TITLE);
      expect(raw.text).not.toContain(RISKY_BODY);
    });

    it('does not add blockedReason to a visible topic', async () => {
      const raw = await rawGet(
        'forum.topics.bySlug',
        { slug: topics.open },
        { token: author.token },
      );
      expect(raw.status).toBe(200);
      expect('blockedReason' in dataOf(raw)).toBe(false);
    });
  });

  describe("author's own blocked replies on web", () => {
    it('returns them in the bySlug first page with an empty body and the reason', async () => {
      const raw = await rawGet(
        'forum.topics.bySlug',
        { slug: topics.open },
        { token: author.token },
      );
      const data = dataOf(raw);
      if (!Array.isArray(data.replies)) throw new Error('expected replies');
      const list = data.replies.filter(isRecord);
      const own = list.find((item) => item.id === replies.ownBlocked);
      expect(own).toBeDefined();
      expect(own?.safetyStatus).toBe('blocked');
      expect(own?.body).toBe('');
      expect(own?.blockedReason).toBe('image');
      expect(list.some((item) => item.id === replies.otherBlocked)).toBe(false);
      expect(raw.text).not.toContain(RISKY_REPLY_OWN);
      expect(raw.text).not.toContain(RISKY_REPLY_OTHER);
    });

    it('returns them through the real tRPC infinite query client (forum.replies.list)', async () => {
      const client = createTRPCClient<AppRouter>({
        links: [
          httpBatchLink({
            url: baseUrl + '/trpc',
            headers: () => ({ authorization: 'Bearer ' + author.token }),
          }),
        ],
      });
      const utils = createTRPCQueryUtils({ client, queryClient: new QueryClient() });
      const data = await utils.forum.replies.list.fetchInfinite(
        { topicId: topics.openId, limit: 20 },
        { pages: 3, getNextPageParam: (lastPage) => lastPage.nextCursor },
      );
      expect(data.pages.length).toBeGreaterThanOrEqual(2);
      const items = data.pages.flatMap((page) => page.items);
      const own = items.find((item) => item.id === replies.ownBlocked);
      expect(own?.safetyStatus).toBe('blocked');
      expect(own?.body).toBe('');
      expect(items.some((item) => item.id === replies.otherBlocked)).toBe(false);
      expect(JSON.stringify(items)).not.toContain(RISKY_REPLY_OWN);
    });

    it('aroundId pointing at the author own blocked reply returns it', async () => {
      const raw = await rawGet(
        'forum.replies.list',
        { topicId: topics.openId, aroundId: replies.ownBlocked },
        { token: author.token },
      );
      expect(raw.status).toBe(200);
      expect(itemsOf(raw).some((item) => item.id === replies.ownBlocked)).toBe(true);
    });

    it('shows the other user only their own blocked reply, as a placeholder', async () => {
      const list = await rawGet(
        'forum.replies.list',
        { topicId: topics.openId },
        { token: other.token },
      );
      const items = itemsOf(list);
      expect(items.map((item) => item.id)).not.toContain(replies.ownBlocked);
      const mine = items.find((item) => item.id === replies.otherBlocked);
      expect(mine?.safetyStatus).toBe('blocked');
      expect(mine?.body).toBe('');
      expect(list.text).not.toContain(RISKY_REPLY_OTHER);
      const around = await rawGet(
        'forum.replies.list',
        { topicId: topics.openId, aroundId: replies.ownBlocked },
        { token: other.token },
      );
      expect(itemsOf(around).map((item) => item.id)).not.toContain(replies.ownBlocked);
    });

    it('does not return blocked replies to anonymous viewers', async () => {
      const who = {};
      const list = await rawGet('forum.replies.list', { topicId: topics.openId }, who);
      const ids = itemsOf(list).map((item) => item.id);
      expect(ids).not.toContain(replies.ownBlocked);
      expect(ids).not.toContain(replies.otherBlocked);
      const around = await rawGet(
        'forum.replies.list',
        { topicId: topics.openId, aroundId: replies.ownBlocked },
        who,
      );
      const missing = await rawGet(
        'forum.replies.list',
        { topicId: topics.openId, aroundId: '00000000-0000-4000-8000-000000000000' },
        who,
      );
      expect(around.text).toBe(missing.text);
      expect(JSON.parse(around.text)).toMatchObject({
        result: { data: { items: [], nextCursor: null } },
      });
    });

    it.each([
      ['input surface', { surface: 'miniapp' }, {}],
      ['surface header', {}, { surfaceHeader: 'miniapp' }],
    ] as const)(
      'miniapp reply lists stay unchanged for the author (%s)',
      async (_l, extra, opts) => {
        const list = await rawGet(
          'forum.replies.list',
          { topicId: topics.openId, limit: 50, ...extra },
          { token: author.token, ...opts },
        );
        const ids = itemsOf(list).map((item) => item.id);
        expect(ids).not.toContain(replies.ownBlocked);
        const topic = await rawGet(
          'forum.topics.bySlug',
          { slug: topics.open, ...extra },
          { token: author.token, ...opts },
        );
        expect(topic.text).not.toContain('"blocked"');
      },
    );
  });

  describe('§8-3 blocked topic is indistinguishable from a missing slug', () => {
    const missingSlug = 'ch266-missing-' + RUN;

    it.each([
      ['other user', () => ({ token: other.token })],
      ['anonymous', () => ({})],
    ] as const)('%s: status, headers and body are byte-identical', async (_label, who) => {
      for (const slug of [topics.text, topics.image, topics.both, topics.none]) {
        const blocked = await rawGet('forum.topics.bySlug', { slug }, who());
        const missing = await rawGet('forum.topics.bySlug', { slug: missingSlug }, who());
        expect(blocked.status).toBe(404);
        expect(blocked.status).toBe(missing.status);
        expect(comparableHeaders(blocked.headers)).toEqual(comparableHeaders(missing.headers));
        expect(errorBodyWithoutPath(blocked.text)).toBe(errorBodyWithoutPath(missing.text));
        expect(blocked.text).not.toContain('blocked');
      }
    });

    it.each([
      ['other user', () => ({ token: other.token })],
      ['anonymous', () => ({})],
    ] as const)(
      '%s: median latency differs by at most 10 ms over 30 interleaved samples',
      async (_l, who) => {
        // Warm-up so JIT and connection setup do not skew the first samples.
        for (let i = 0; i < 5; i += 1) {
          await rawGet('forum.topics.bySlug', { slug: topics.both }, who());
          await rawGet('forum.topics.bySlug', { slug: missingSlug }, who());
        }
        const blockedMs: number[] = [];
        const missingMs: number[] = [];
        // Interleaved, alternating which one goes first, so drift hits both.
        for (let i = 0; i < 30; i += 1) {
          const order = i % 2 === 0 ? ['blocked', 'missing'] : ['missing', 'blocked'];
          for (const which of order) {
            const raw = await rawGet(
              'forum.topics.bySlug',
              { slug: which === 'blocked' ? topics.both : missingSlug },
              who(),
            );
            (which === 'blocked' ? blockedMs : missingMs).push(raw.ms);
          }
        }
        const diff = Math.abs(median(blockedMs) - median(missingMs));
        console.log(
          'CH-266 §8-3 latency ' +
            _l +
            ': median blocked=' +
            median(blockedMs).toFixed(2) +
            'ms missing=' +
            median(missingMs).toFixed(2) +
            'ms diff=' +
            diff.toFixed(2) +
            'ms',
        );
        expect(diff).toBeLessThanOrEqual(10);
      },
    );
  });
});
