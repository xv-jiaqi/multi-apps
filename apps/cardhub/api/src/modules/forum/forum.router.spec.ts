import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import { TrpcBase } from '../../trpc/trpc-base';
import { ForumRouter } from './forum.router';
import { stubContentSecurity } from '../content-security/content-security.test-stub';
import type { PrismaService } from '../prisma/prisma.service';
import type { TrpcContext } from '../../trpc/context';
import type { UserRateLimiter } from '../../bootstrap/rate-limiters';

const allowAll: UserRateLimiter = {
  hit: async () => ({ limited: false, totalHits: 1, limit: 10 }),
};

/**
 * Verifies the M6 forum router invariants the rest of the system depends on:
 *   1. cursor pagination returns nextCursor only when there are more rows
 *   2. authedProcedure middleware really gates topics.create against anon
 *   3. the 5-minute edit window is enforced
 *   4. admins can delete any topic, ordinary users cannot
 *
 * The Prisma layer is mocked so the suite stays a pure unit test —
 * full e2e coverage lives in the supertest integration spec.
 */
function makeRouter() {
  const topicFindMany = jest.fn();
  const topicFindUnique = jest.fn();
  const topicCreate = jest.fn();
  const topicUpdate = jest.fn();
  const topicDelete = jest.fn();
  const replyFindMany = jest.fn();
  const replyFindUnique = jest.fn();
  const replyCreate = jest.fn();
  const replyDelete = jest.fn();
  const userFindUnique = jest.fn();

  const prisma = {
    topic: {
      findMany: topicFindMany,
      findUnique: topicFindUnique,
      create: topicCreate,
      update: topicUpdate,
      delete: topicDelete,
    },
    reply: {
      findMany: replyFindMany,
      findUnique: replyFindUnique,
      create: replyCreate,
      delete: replyDelete,
      groupBy: jest.fn().mockResolvedValue([]),
    },
    user: { findUnique: userFindUnique, findMany: jest.fn().mockResolvedValue([]) },
    notification: {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    auditLog: { create: jest.fn() },
    $transaction: jest.fn(async (callback: (tx: unknown) => unknown) => callback(prisma)),
  } as unknown as PrismaService;

  const router = new ForumRouter(new TrpcBase(), prisma, stubContentSecurity());
  const built = router.build();

  function caller(user: TrpcContext['user']) {
    return built.createCaller({
      req: {} as never,
      res: {} as never,
      user,
      userRateLimit: allowAll,
    });
  }

  return {
    caller,
    topicFindMany,
    topicFindUnique,
    topicCreate,
    topicUpdate,
    topicDelete,
    replyFindMany,
    replyFindUnique,
    replyCreate,
    replyDelete,
    userFindUnique,
  };
}

function makeTopicRow(
  overrides: Partial<{
    id: string;
    slug: string;
    title: string;
    body: string;
    pinned: boolean;
    editedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    userId: string;
    username: string;
    replyCount: number;
  }> = {},
) {
  const id = overrides.id ?? 'topic-1';
  const username = overrides.username ?? 'alice';
  return {
    id,
    slug: overrides.slug ?? `${overrides.title ?? 'topic'}-${id}`,
    title: overrides.title ?? 'sample',
    body: overrides.body ?? 'body',
    pinned: overrides.pinned ?? false,
    safetyStatus: 'UNCHECKED',
    editedAt: overrides.editedAt ?? null,
    createdAt: overrides.createdAt ?? new Date('2026-05-01T00:00:00Z'),
    updatedAt: overrides.updatedAt ?? new Date('2026-05-01T00:00:00Z'),
    userId: overrides.userId ?? 'u-alice',
    user: { id: overrides.userId ?? 'u-alice', username },
    _count: { replies: overrides.replyCount ?? 0 },
  };
}

describe('ForumRouter.topics.list', () => {
  it('rejects a cursor longer than a uuid', async () => {
    const { caller, topicFindMany } = makeRouter();

    await expect(caller(null).topics.list({ cursor: 'x'.repeat(37) })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });

    expect(topicFindMany).not.toHaveBeenCalled();
  });

  it('returns nextCursor only when more rows exist beyond the limit', async () => {
    const { caller, topicFindMany } = makeRouter();
    // 3 rows when limit=2 → hasMore=true, nextCursor=last-of-page id.
    topicFindMany.mockResolvedValueOnce([
      makeTopicRow({ id: 't1' }),
      makeTopicRow({ id: 't2' }),
      makeTopicRow({ id: 't3' }),
    ]);

    const page = await caller(null).topics.list({ limit: 2 });
    expect(page.items.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(page.items[0]?.excerpt).toBe('body');
    expect(page.nextCursor).toBe('t2');

    // Now: only 1 row when limit=2 → no more pages.
    topicFindMany.mockResolvedValueOnce([makeTopicRow({ id: 't4' })]);
    const tail = await caller(null).topics.list({ limit: 2, cursor: 't2' });
    expect(tail.items).toHaveLength(1);
    expect(tail.nextCursor).toBeNull();
    // Cursor argument is forwarded to Prisma with skip:1 so the cursor row
    // itself isn't returned twice.
    const cursorArg = topicFindMany.mock.calls[1]?.[0];
    expect(cursorArg?.cursor).toEqual({ id: 't2' });
    expect(cursorArg?.skip).toBe(1);
    expect(cursorArg?.orderBy).toEqual([{ pinned: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]);
  });

  it('returns a plain-text excerpt computed from Markdown body', async () => {
    const { caller, topicFindMany } = makeRouter();
    topicFindMany.mockResolvedValueOnce([
      makeTopicRow({
        body: '# Heading\n![alt](https://example.com/a.png)\nRead [docs](https://example.com).',
      }),
    ]);

    const page = await caller(null).topics.list({ limit: 20 });

    expect(page.items[0]?.excerpt).toBe('Heading Read docs.');
    expect(page.items[0]).not.toHaveProperty('body');
  });
});

describe('ForumRouter.topics.bySlug', () => {
  it('returns serverNow and editableUntil for client clock correction', async () => {
    const { caller, topicFindUnique, replyFindMany } = makeRouter();
    topicFindUnique.mockResolvedValueOnce(
      makeTopicRow({ createdAt: new Date('2026-05-01T00:00:00Z') }),
    );
    replyFindMany.mockResolvedValueOnce([]);

    const topic = await caller(null).topics.bySlug({ slug: 'sample-topic' });

    expect(topic.editableUntil).toBe('2026-05-01T00:05:00.000Z');
    expect(Date.parse(topic.serverNow)).not.toBeNaN();
    expect(topic.body).toBe('body');
    expect(topic.excerpt).toBe('body');
  });
});

describe('ForumRouter.topics.create', () => {
  it('rejects anonymous callers via authedProcedure middleware', async () => {
    const { caller } = makeRouter();
    await expect(
      caller(null).topics.create({ title: 'hello world', body: 'body' }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  const alice = {
    sub: 'u-alice',
    username: 'alice',
    role: 'user' as const,
    tokenVersion: 0,
    bannedAt: null,
  };

  function slugClash() {
    return new PrismaClientKnownRequestError('Unique constraint failed on the fields: (`slug`)', {
      code: 'P2002',
      clientVersion: 'test',
    });
  }

  it.each(['Pikachu Deck 2026', '皮卡丘卡组'])(
    'gives "%s" a slug with no title characters (CH-254 AC8-13)',
    async (title) => {
      const { caller, topicCreate } = makeRouter();
      topicCreate.mockImplementation(async ({ data }: { data: { slug: string } }) =>
        makeTopicRow({ slug: data.slug, title }),
      );
      const created = await caller(alice).topics.create({ title, body: 'body' });
      expect(created.slug).toMatch(/^topic-[a-z0-9]{10}$/);
      expect(created.slug).not.toMatch(/pikachu|deck|2026/);
    },
  );

  it('retries a slug clash with a new slug, up to 5 attempts', async () => {
    const { caller, topicCreate } = makeRouter();
    topicCreate
      .mockRejectedValueOnce(slugClash())
      .mockRejectedValueOnce(slugClash())
      .mockImplementationOnce(async ({ data }: { data: { slug: string } }) =>
        makeTopicRow({ slug: data.slug }),
      );
    const created = await caller(alice).topics.create({ title: 'clash', body: 'body' });
    const slugs = topicCreate.mock.calls.map((call) => call[0].data.slug);
    expect(slugs).toHaveLength(3);
    expect(new Set(slugs).size).toBe(3);
    expect(created.slug).toBe(slugs[2]);
  });

  it('gives up after 5 slug clashes', async () => {
    const { caller, topicCreate } = makeRouter();
    topicCreate.mockRejectedValue(slugClash());
    await expect(caller(alice).topics.create({ title: 'clash', body: 'body' })).rejects.toThrow();
    expect(topicCreate).toHaveBeenCalledTimes(5);
  });
});

describe('ForumRouter.topics.update', () => {
  it('writes editedAt when the owner edits inside the 5-minute window', async () => {
    const { caller, topicFindUnique, topicUpdate } = makeRouter();
    topicFindUnique.mockResolvedValueOnce({
      id: 't-current',
      userId: 'u-alice',
      createdAt: new Date(),
    });
    topicUpdate.mockResolvedValueOnce(
      makeTopicRow({
        id: 't-current',
        title: 'edited title',
        body: 'edited body',
        editedAt: new Date('2026-05-01T00:01:00Z'),
      }),
    );

    const result = await caller({
      sub: 'u-alice',
      username: 'alice',
      role: 'user',
      tokenVersion: 0,
      bannedAt: null,
    }).topics.update({
      id: '11111111-1111-4111-a111-111111111111',
      title: 'edited title',
      body: 'edited body',
    });

    expect(topicUpdate.mock.calls[0]?.[0].data).toEqual({
      title: 'edited title',
      body: 'edited body',
      editedAt: expect.any(Date),
      safetyStatus: 'UNCHECKED',
    });
    expect(result.editedAt).toBe('2026-05-01T00:01:00.000Z');
  });

  it('forbids edits after the 5-minute window even for the owner', async () => {
    const { caller, topicFindUnique } = makeRouter();
    const longAgo = new Date(Date.now() - 10 * 60_000);
    topicFindUnique.mockResolvedValueOnce({
      id: 't-old',
      userId: 'u-alice',
      createdAt: longAgo,
    });

    await expect(
      caller({
        sub: 'u-alice',
        username: 'alice',
        role: 'user',
        tokenVersion: 0,
        bannedAt: null,
      }).topics.update({
        id: '11111111-1111-4111-a111-111111111111',
        title: 'still the same',
        body: 'edited later',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('ForumRouter.topics.setPinned', () => {
  it('lets admins pin a topic without marking it edited', async () => {
    const { caller, topicFindUnique, topicUpdate, userFindUnique } = makeRouter();
    userFindUnique.mockResolvedValueOnce({ role: 'admin', bannedAt: null });
    topicFindUnique.mockResolvedValueOnce({ id: 't-pin' });
    topicUpdate.mockResolvedValueOnce(
      makeTopicRow({
        id: 't-pin',
        pinned: true,
        editedAt: null,
        updatedAt: new Date('2026-05-01T00:10:00Z'),
      }),
    );

    const result = await caller({
      sub: 'u-admin',
      username: 'admin',
      role: 'admin',
      tokenVersion: 0,
      bannedAt: null,
    }).topics.setPinned({
      id: '44444444-4444-4444-a444-444444444444',
      pinned: true,
    });

    expect(topicUpdate.mock.calls[0]?.[0].data).toEqual({ pinned: true });
    expect(result.pinned).toBe(true);
    expect(result.editedAt).toBeNull();
  });

  it('rejects non-admin callers with FORBIDDEN', async () => {
    const { caller, topicUpdate, userFindUnique } = makeRouter();
    userFindUnique.mockResolvedValueOnce({ role: 'user' });

    await expect(
      caller({
        sub: 'u-bob',
        username: 'bob',
        role: 'user',
        tokenVersion: 0,
        bannedAt: null,
      }).topics.setPinned({
        id: '55555555-5555-4555-a555-555555555555',
        pinned: true,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(topicUpdate).not.toHaveBeenCalled();
  });
});

describe('ForumRouter.topics.delete', () => {
  it('lets an admin delete a topic owned by someone else', async () => {
    const { caller, topicFindUnique, topicDelete, userFindUnique } = makeRouter();
    topicFindUnique.mockResolvedValueOnce({
      id: 't-spam',
      userId: 'u-alice',
      title: 'spam',
      createdAt: new Date(),
    });
    userFindUnique.mockResolvedValueOnce({ role: 'admin', bannedAt: null });
    topicDelete.mockResolvedValueOnce({});

    const result = await caller({
      sub: 'u-admin',
      username: 'admin',
      role: 'admin',
      tokenVersion: 0,
      bannedAt: null,
    }).topics.delete({
      id: '22222222-2222-4222-a222-222222222222',
    });
    expect(result).toEqual({ ok: true });
    expect(topicDelete).toHaveBeenCalledTimes(1);
  });

  it('rejects non-admin non-owner callers with FORBIDDEN', async () => {
    const { caller, topicFindUnique, topicDelete, userFindUnique } = makeRouter();
    topicFindUnique.mockResolvedValueOnce({
      id: 't-other',
      userId: 'u-alice',
      createdAt: new Date(),
    });
    userFindUnique.mockResolvedValueOnce({ role: 'user' });

    await expect(
      caller({
        sub: 'u-bob',
        username: 'bob',
        role: 'user',
        tokenVersion: 0,
        bannedAt: null,
      }).topics.delete({
        id: '33333333-3333-4333-a333-333333333333',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(topicDelete).not.toHaveBeenCalled();
  });
});

describe('ForumRouter content safety (CH-248)', () => {
  it('keeps unchecked topics on the default web list and omits them from miniapp', async () => {
    const { caller, topicFindMany } = makeRouter();
    topicFindMany.mockResolvedValue([]);

    await caller(null).topics.list({ limit: 20 });
    expect(topicFindMany.mock.calls[0]?.[0]?.where).toEqual({
      safetyStatus: { in: ['PASS', 'UNCHECKED'] },
    });

    await caller(null).topics.list({ limit: 20, surface: 'miniapp' });
    expect(topicFindMany.mock.calls[1]?.[0]?.where).toEqual({ safetyStatus: 'PASS' });
  });

  it('hides an unchecked topic from miniapp bySlug even for the author', async () => {
    const { caller, topicFindUnique } = makeRouter();
    topicFindUnique.mockResolvedValueOnce(makeTopicRow({ id: 't1', userId: 'u-alice' }));

    await expect(
      caller({
        sub: 'u-alice',
        username: 'alice',
        role: 'user',
        tokenVersion: 0,
        bannedAt: null,
      }).topics.bySlug({ slug: 'sample-topic', surface: 'miniapp' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it.each(['REVIEW', 'RISKY'] as const)(
    'does not publish a %s topic as unchecked when an edit cannot be re-checked',
    async (previous) => {
      const { caller, topicFindUnique, topicUpdate } = makeRouter();
      topicFindUnique.mockResolvedValueOnce({
        id: 't-held',
        userId: 'u-alice',
        createdAt: new Date(),
        safetyStatus: previous,
      });
      topicUpdate.mockResolvedValueOnce(
        makeTopicRow({
          id: 't-held',
          title: 'edited title',
          body: 'edited body',
          editedAt: new Date('2026-05-01T00:01:00Z'),
        }),
      );

      await caller({
        sub: 'u-alice',
        username: 'alice',
        role: 'user',
        tokenVersion: 0,
        bannedAt: null,
      }).topics.update({
        id: '11111111-1111-4111-a111-111111111111',
        title: 'edited title',
        body: 'edited body',
      });

      expect(topicUpdate.mock.calls[0]?.[0].data.safetyStatus).toBe(previous);
    },
  );
});
