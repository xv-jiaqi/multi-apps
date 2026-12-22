import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import { APP_ERROR_CODES } from '@repo/shared';
import { TrpcBase } from '../../trpc/trpc-base';
import { CommentsRouter } from './comments.router';
import { stubContentSecurity } from '../content-security/content-security.test-stub';
import type { PrismaService } from '../prisma/prisma.service';
import type { TrpcContext } from '../../trpc/context';

/**
 * Verifies the read/write split that backs PRD Story 3.4 / 3.5:
 * comments.listForCard is public, comments.create is gated by
 * authedProcedure. The TrpcBase factory is the same one wired into
 * production, so an UNAUTHORIZED context is genuinely rejected by the
 * middleware rather than only by a defensive check inside the procedure.
 */

function makeRouter() {
  const cardFindUnique = jest.fn();
  const seriesFindUnique = jest.fn();
  const commentFindMany = jest.fn().mockResolvedValue([]);
  const commentGroupBy = jest.fn().mockResolvedValue([]);
  const commentCreate = jest.fn();
  const commentFindUnique = jest.fn();
  const commentDelete = jest.fn();
  const userFindUnique = jest.fn();
  const auditCreate = jest.fn();
  const queryRaw = jest.fn().mockResolvedValue([]);
  const prisma = {
    card: { findUnique: cardFindUnique },
    series: { findUnique: seriesFindUnique },
    comment: {
      findMany: commentFindMany,
      groupBy: commentGroupBy,
      create: commentCreate,
      findUnique: commentFindUnique,
      delete: commentDelete,
    },
    user: { findUnique: userFindUnique, findMany: jest.fn().mockResolvedValue([]) },
    notification: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    auditLog: { create: auditCreate },
    $queryRaw: queryRaw,
    $transaction: jest.fn(async (callback: (tx: unknown) => unknown) => callback(prisma)),
  } as unknown as PrismaService;

  const router = new CommentsRouter(new TrpcBase(), prisma, stubContentSecurity());
  const built = router.build();

  function caller(user: TrpcContext['user']) {
    return built.createCaller({
      req: {} as never,
      res: {} as never,
      user,
      // Quota behavior is covered end to end in test/user-rate-limit.e2e-spec.ts.
      userRateLimit: { hit: async () => ({ limited: false, totalHits: 1, limit: 1 }) },
    });
  }

  return {
    caller,
    cardFindUnique,
    seriesFindUnique,
    commentFindMany,
    commentGroupBy,
    commentCreate,
    commentFindUnique,
    commentDelete,
    userFindUnique,
    auditCreate,
    queryRaw,
  };
}

describe('CommentsRouter.listForCard', () => {
  it('is public and returns mapped DTOs ordered by router input', async () => {
    const { caller, cardFindUnique, commentFindMany } = makeRouter();
    cardFindUnique.mockResolvedValueOnce({ id: 'card-1' });
    commentFindMany.mockResolvedValueOnce([
      {
        id: 'cm-1',
        content: 'hi',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        user: { id: 'u1', username: 'alice' },
        safetyStatus: 'UNCHECKED',
      },
    ]);

    const result = await caller(null).listForCard({ cardSlug: 'aurora-knight' });
    expect(result).toEqual([
      {
        id: 'cm-1',
        content: 'hi',
        createdAt: '2026-05-01T00:00:00.000Z',
        user: { id: 'u1', username: 'alice' },
        safetyStatus: 'unchecked',
        replyCount: 0,
        replies: [],
        repliesNextCursor: null,
      },
    ]);
    expect(commentFindMany.mock.calls[0]?.[0]?.orderBy).toEqual([
      { createdAt: 'desc' },
      { id: 'desc' },
    ]);
    expect(commentFindMany.mock.calls[0]?.[0]?.where).toEqual({
      cardId: 'card-1',
      parentId: null,
      AND: [{ safetyStatus: { in: ['PASS', 'UNCHECKED'] } }],
    });
  });

  it('returns NOT_FOUND when the card slug is unknown', async () => {
    const { caller, cardFindUnique } = makeRouter();
    cardFindUnique.mockResolvedValueOnce(null);

    await expect(caller(null).listForCard({ cardSlug: 'no-card' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('CommentsRouter.listForSeries', () => {
  it('is public and returns comments for a series target', async () => {
    const { caller, seriesFindUnique, commentFindMany } = makeRouter();
    seriesFindUnique.mockResolvedValueOnce({ id: 'series-1' });
    commentFindMany.mockResolvedValueOnce([
      {
        id: 'cm-series',
        content: 'great set',
        createdAt: new Date('2026-05-02T00:00:00Z'),
        user: { id: 'u1', username: 'alice' },
        safetyStatus: 'UNCHECKED',
      },
    ]);

    const result = await caller(null).listForSeries({ seriesSlug: 'sky-dawn' });
    expect(result).toEqual([
      {
        id: 'cm-series',
        content: 'great set',
        createdAt: '2026-05-02T00:00:00.000Z',
        user: { id: 'u1', username: 'alice' },
        safetyStatus: 'unchecked',
        replyCount: 0,
        replies: [],
        repliesNextCursor: null,
      },
    ]);
    expect(commentFindMany.mock.calls[0]?.[0]).toEqual({
      where: {
        seriesId: 'series-1',
        parentId: null,
        AND: [{ safetyStatus: { in: ['PASS', 'UNCHECKED'] } }],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
      include: { user: { select: { id: true, username: true } } },
    });
  });

  it('returns NOT_FOUND when the series slug is unknown', async () => {
    const { caller, seriesFindUnique } = makeRouter();
    seriesFindUnique.mockResolvedValueOnce(null);

    await expect(caller(null).listForSeries({ seriesSlug: 'no-series' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('CommentsRouter.create', () => {
  it('rejects anonymous calls via the authedProcedure middleware', async () => {
    const { caller } = makeRouter();
    await expect(
      caller(null).create({ cardSlug: 'aurora-knight', content: 'hi' }),
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      cause: { appCode: APP_ERROR_CODES.UNAUTHORIZED },
    });
  });

  it('persists the comment with userId resolved from ctx.user.sub', async () => {
    const { caller, cardFindUnique, commentCreate } = makeRouter();
    cardFindUnique.mockResolvedValueOnce({ id: 'card-1' });
    commentCreate.mockResolvedValueOnce({
      id: 'cm-new',
      content: 'great card',
      createdAt: new Date('2026-05-01T00:00:00Z'),
      user: { id: 'u-alice', username: 'alice' },
      safetyStatus: 'UNCHECKED',
    });

    const result = await caller({
      sub: 'u-alice',
      username: 'alice',
      role: 'user',
      tokenVersion: 0,
      bannedAt: null,
    }).create({
      cardSlug: 'aurora-knight',
      content: 'great card',
    });

    expect(result).toEqual({
      id: 'cm-new',
      content: 'great card',
      createdAt: '2026-05-01T00:00:00.000Z',
      user: { id: 'u-alice', username: 'alice' },
      safetyStatus: 'unchecked',
    });
    const createArgs = commentCreate.mock.calls[0]?.[0]?.data;
    expect(createArgs).toEqual({
      content: 'great card',
      cardId: 'card-1',
      userId: 'u-alice',
      safetyStatus: 'UNCHECKED',
    });
  });

  it('returns NOT_FOUND when targeting an unknown card', async () => {
    const { caller, cardFindUnique } = makeRouter();
    cardFindUnique.mockResolvedValueOnce(null);
    await expect(
      caller({
        sub: 'u-alice',
        username: 'alice',
        role: 'user',
        tokenVersion: 0,
        bannedAt: null,
      }).create({
        cardSlug: 'ghost-card',
        content: 'hi',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('CommentsRouter.createForSeries', () => {
  it('rejects anonymous calls via the authedProcedure middleware', async () => {
    const { caller } = makeRouter();
    await expect(
      caller(null).createForSeries({ seriesSlug: 'sky-dawn', content: 'hi' }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('persists the comment against a series target', async () => {
    const { caller, seriesFindUnique, commentCreate } = makeRouter();
    seriesFindUnique.mockResolvedValueOnce({ id: 'series-1' });
    commentCreate.mockResolvedValueOnce({
      id: 'cm-new',
      content: 'great series',
      createdAt: new Date('2026-05-02T00:00:00Z'),
      user: { id: 'u-alice', username: 'alice' },
      safetyStatus: 'UNCHECKED',
    });

    const result = await caller({
      sub: 'u-alice',
      username: 'alice',
      role: 'user',
      tokenVersion: 0,
      bannedAt: null,
    }).createForSeries({
      seriesSlug: 'sky-dawn',
      content: 'great series',
    });

    expect(result).toEqual({
      id: 'cm-new',
      content: 'great series',
      createdAt: '2026-05-02T00:00:00.000Z',
      user: { id: 'u-alice', username: 'alice' },
      safetyStatus: 'unchecked',
    });
    expect(commentCreate.mock.calls[0]?.[0]?.data).toEqual({
      content: 'great series',
      seriesId: 'series-1',
      userId: 'u-alice',
      safetyStatus: 'UNCHECKED',
    });
  });

  it('returns NOT_FOUND when targeting an unknown series', async () => {
    const { caller, seriesFindUnique } = makeRouter();
    seriesFindUnique.mockResolvedValueOnce(null);

    await expect(
      caller({
        sub: 'u-alice',
        username: 'alice',
        role: 'user',
        tokenVersion: 0,
        bannedAt: null,
      }).createForSeries({
        seriesSlug: 'ghost-series',
        content: 'hi',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('CommentsRouter.delete', () => {
  it('allows the comment author to delete their own comment without an admin lookup', async () => {
    const { caller, commentFindUnique, commentDelete, userFindUnique } = makeRouter();
    commentFindUnique.mockResolvedValueOnce({ id: 'cm-1', userId: 'u-alice' });
    commentDelete.mockResolvedValueOnce({ id: 'cm-1' });

    await expect(
      caller({
        sub: 'u-alice',
        username: 'alice',
        role: 'user',
        tokenVersion: 0,
        bannedAt: null,
      }).delete({
        id: '11111111-1111-4111-8111-111111111111',
      }),
    ).resolves.toEqual({ ok: true });

    expect(userFindUnique).not.toHaveBeenCalled();
    expect(commentDelete).toHaveBeenCalledWith({
      where: { id: '11111111-1111-4111-8111-111111111111' },
    });
  });

  it('allows an admin to delete another user comment', async () => {
    const { caller, commentFindUnique, commentDelete, userFindUnique } = makeRouter();
    commentFindUnique.mockResolvedValueOnce({
      id: 'cm-1',
      userId: 'u-alice',
      content: 'hi',
    });
    userFindUnique.mockResolvedValueOnce({ role: 'admin', bannedAt: null });
    commentDelete.mockResolvedValueOnce({ id: 'cm-1' });

    await expect(
      caller({
        sub: 'u-admin',
        username: 'admin',
        role: 'admin',
        tokenVersion: 0,
        bannedAt: null,
      }).delete({
        id: '22222222-2222-4222-8222-222222222222',
      }),
    ).resolves.toEqual({ ok: true });

    expect(userFindUnique).toHaveBeenCalledWith({
      where: { id: 'u-admin' },
      select: { role: true, bannedAt: true },
    });
    expect(commentDelete).toHaveBeenCalledWith({
      where: { id: '22222222-2222-4222-8222-222222222222' },
    });
  });

  it('rejects a non-admin deleting someone else comment', async () => {
    const { caller, commentFindUnique, commentDelete, userFindUnique } = makeRouter();
    commentFindUnique.mockResolvedValueOnce({ id: 'cm-1', userId: 'u-alice' });
    userFindUnique.mockResolvedValueOnce({ role: 'user' });

    await expect(
      caller({
        sub: 'u-bob',
        username: 'bob',
        role: 'user',
        tokenVersion: 0,
        bannedAt: null,
      }).delete({
        id: '33333333-3333-4333-8333-333333333333',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect(commentDelete).not.toHaveBeenCalled();
  });

  it('returns NOT_FOUND when the comment is already gone', async () => {
    const { caller, commentFindUnique, commentDelete } = makeRouter();
    commentFindUnique.mockResolvedValueOnce(null);

    await expect(
      caller({
        sub: 'u-alice',
        username: 'alice',
        role: 'user',
        tokenVersion: 0,
        bannedAt: null,
      }).delete({
        id: '44444444-4444-4444-8444-444444444444',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(commentDelete).not.toHaveBeenCalled();
  });
});

const alice = {
  sub: 'u-alice',
  username: 'alice',
  role: 'user' as const,
  tokenVersion: 0,
  bannedAt: null,
};

const parentId = '11111111-1111-4111-8111-111111111111';

describe('CommentsRouter replies', () => {
  it('returns the oldest three replies from the preview query, the live count, and a cursor', async () => {
    const { caller, cardFindUnique, commentFindMany, commentGroupBy, queryRaw } = makeRouter();
    cardFindUnique.mockResolvedValueOnce({ id: 'card-1' });
    commentFindMany.mockResolvedValueOnce([
      {
        id: '11111111-1111-4111-8111-111111111111',
        content: 'top',
        createdAt: new Date('2026-05-03T00:00:00Z'),
        user: { id: 'u1', username: 'alice' },
      },
    ]);
    queryRaw.mockResolvedValueOnce([
      {
        id: '22222222-2222-4222-8222-222222222222',
        parentId: '11111111-1111-4111-8111-111111111111',
        content: 'first',
        createdAt: new Date('2026-05-03T01:00:00Z'),
        userId: '33333333-3333-4333-8333-333333333333',
        username: 'bob',
        safetyStatus: 'PASS',
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        parentId: '11111111-1111-4111-8111-111111111111',
        content: 'second',
        createdAt: new Date('2026-05-03T02:00:00Z'),
        userId: '55555555-5555-4555-8555-555555555555',
        username: 'cara',
        safetyStatus: 'PASS',
      },
      {
        id: '66666666-6666-4666-8666-666666666666',
        parentId: '11111111-1111-4111-8111-111111111111',
        content: 'third',
        createdAt: new Date('2026-05-03T03:00:00Z'),
        userId: '33333333-3333-4333-8333-333333333333',
        username: 'bob',
        safetyStatus: 'PASS',
      },
    ]);
    commentGroupBy.mockResolvedValueOnce([
      { parentId: '11111111-1111-4111-8111-111111111111', _count: { _all: 5 } },
    ]);

    const result = await caller(null).listForCard({ cardSlug: 'aurora-knight' });
    expect(result[0]?.replyCount).toBe(5);
    expect(result[0]?.replies.map((reply) => reply.id)).toEqual([
      '22222222-2222-4222-8222-222222222222',
      '44444444-4444-4444-8444-444444444444',
      '66666666-6666-4666-8666-666666666666',
    ]);
    expect(result[0]?.repliesNextCursor).toBe('66666666-6666-4666-8666-666666666666');
    expect(commentFindMany).toHaveBeenCalledTimes(1);
    const sql = queryRaw.mock.calls[0]?.[0];
    const text = Array.isArray(sql?.strings) ? sql.strings.join(' ') : String(sql);
    expect(text).toContain('LIMIT');
    expect(text).toContain('LATERAL');
  });

  it('pages replies after the cursor and hides a reply parent', async () => {
    const { caller, commentFindUnique, commentFindMany } = makeRouter();
    const cursor = '33333333-3333-4333-8333-333333333333';
    const nextId = '44444444-4444-4444-8444-444444444444';
    commentFindUnique.mockResolvedValueOnce({ parentId: null, safetyStatus: 'PASS' });
    commentFindUnique.mockResolvedValueOnce({ parentId });
    commentFindMany.mockResolvedValueOnce([
      {
        id: nextId,
        content: 'fourth',
        createdAt: new Date('2026-05-03T04:00:00Z'),
        user: { id: 'u3', username: 'cara' },
        safetyStatus: 'UNCHECKED',
      },
      {
        id: '55555555-5555-4555-8555-555555555555',
        content: 'fifth',
        createdAt: new Date('2026-05-03T05:00:00Z'),
        user: { id: 'u2', username: 'bob' },
        safetyStatus: 'UNCHECKED',
      },
    ]);

    const page = await caller(null).listReplies({ parentId, cursor, limit: 1 });
    expect(page).toEqual({
      items: [
        {
          id: nextId,
          content: 'fourth',
          createdAt: '2026-05-03T04:00:00.000Z',
          user: { id: 'u3', username: 'cara' },
          safetyStatus: 'unchecked',
        },
      ],
      nextCursor: nextId,
    });
    expect(commentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { parentId, AND: [{ safetyStatus: { in: ['PASS', 'UNCHECKED'] } }] },
        cursor: { id: cursor },
        skip: 1,
        take: 2,
      }),
    );

    commentFindUnique.mockResolvedValueOnce({ parentId: 'cm-1' });
    await expect(caller(null).listReplies({ parentId })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });

    commentFindUnique.mockResolvedValueOnce({ parentId: null, safetyStatus: 'PASS' });
    commentFindUnique.mockResolvedValueOnce({ parentId: '77777777-7777-4777-8777-777777777777' });
    await expect(
      caller(null).listReplies({
        parentId,
        cursor: '88888888-8888-4888-8888-888888888888',
      }),
    ).resolves.toEqual({ items: [], nextCursor: null });
    expect(commentFindMany).toHaveBeenCalledTimes(1);
  });

  it('stores a card reply and rejects a blank mention or a parent that is not top-level here', async () => {
    const { caller, cardFindUnique, commentFindUnique, commentFindMany, commentCreate } =
      makeRouter();
    cardFindUnique.mockResolvedValue({ id: 'card-1' });
    commentFindUnique.mockResolvedValueOnce({
      id: parentId,
      parentId: null,
      safetyStatus: 'PASS',
      cardId: 'card-1',
      seriesId: null,
    });
    commentFindMany.mockResolvedValueOnce([]);
    commentCreate.mockResolvedValueOnce({
      id: 'r-new',
      content: '@bob looks good',
      createdAt: new Date('2026-05-03T06:00:00Z'),
      user: { id: 'u-alice', username: 'alice' },
      safetyStatus: 'UNCHECKED',
    });

    await caller(alice).create({
      cardSlug: 'aurora-knight',
      content: '@bob looks good',
      parentId,
    });
    expect(commentCreate.mock.calls[0]?.[0]?.data).toEqual({
      content: '@bob looks good',
      cardId: 'card-1',
      userId: 'u-alice',
      parentId,
      safetyStatus: 'UNCHECKED',
    });

    commentFindUnique.mockResolvedValueOnce({
      id: parentId,
      parentId: null,
      safetyStatus: 'PASS',
      cardId: 'card-1',
      seriesId: null,
    });
    commentCreate.mockRejectedValueOnce(
      new PrismaClientKnownRequestError('fk', {
        code: 'P2003',
        clientVersion: 'test',
        meta: { constraint: 'comments_parentId_fkey', field_name: 'parentId' },
      }),
    );
    await expect(
      caller(alice).create({ cardSlug: 'aurora-knight', content: 'too late', parentId }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      cause: { appCode: APP_ERROR_CODES.COMMENT_PARENT_GONE },
    });

    commentFindUnique.mockResolvedValueOnce({
      id: parentId,
      parentId: null,
      safetyStatus: 'PASS',
      cardId: 'card-1',
      seriesId: null,
    });
    commentFindMany.mockResolvedValueOnce([{ user: { username: 'bob' } }]);
    await expect(
      caller(alice).create({ cardSlug: 'aurora-knight', content: '  @bob  ', parentId }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      cause: { appCode: APP_ERROR_CODES.VALIDATION },
    });

    commentFindUnique.mockResolvedValueOnce({
      id: parentId,
      parentId: 'cm-top',
      cardId: 'card-1',
      seriesId: null,
    });
    await expect(
      caller(alice).create({ cardSlug: 'aurora-knight', content: 'hi', parentId }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      cause: { appCode: APP_ERROR_CODES.COMMENT_PARENT_GONE },
    });

    commentFindUnique.mockResolvedValueOnce(null);
    await expect(
      caller(alice).create({ cardSlug: 'aurora-knight', content: 'hi', parentId }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      cause: { appCode: APP_ERROR_CODES.COMMENT_PARENT_GONE },
    });

    commentFindUnique.mockResolvedValueOnce({
      id: parentId,
      parentId: null,
      safetyStatus: 'PASS',
      cardId: 'other-card',
      seriesId: null,
    });
    await expect(
      caller(alice).create({ cardSlug: 'aurora-knight', content: 'hi', parentId }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      cause: { appCode: APP_ERROR_CODES.COMMENT_PARENT_GONE },
    });
    expect(commentCreate).toHaveBeenCalledTimes(2);
  });

  it('stores a series reply on that series top-level comment', async () => {
    const { caller, seriesFindUnique, commentFindUnique, commentFindMany, commentCreate } =
      makeRouter();
    seriesFindUnique.mockResolvedValueOnce({ id: 'series-1' });
    commentFindUnique.mockResolvedValueOnce({
      id: parentId,
      parentId: null,
      safetyStatus: 'PASS',
      cardId: null,
      seriesId: 'series-1',
    });
    commentFindMany.mockResolvedValueOnce([]);
    commentCreate.mockResolvedValueOnce({
      id: 'r-series',
      content: 'nice set',
      createdAt: new Date('2026-05-03T07:00:00Z'),
      user: { id: 'u-alice', username: 'alice' },
      safetyStatus: 'UNCHECKED',
    });

    await caller(alice).createForSeries({
      seriesSlug: 'sky-dawn',
      content: 'nice set',
      parentId,
    });
    expect(commentCreate.mock.calls[0]?.[0]?.data).toEqual({
      content: 'nice set',
      seriesId: 'series-1',
      userId: 'u-alice',
      parentId,
      safetyStatus: 'UNCHECKED',
    });
  });
});

describe('CommentsRouter.listForCard preview safetyStatus', () => {
  const aliceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const bobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const parentId = '11111111-1111-4111-8111-111111111111';
  const aliceReplyId = '22222222-2222-4222-8222-222222222222';
  const bobReplyId = '44444444-4444-4444-8444-444444444444';

  async function listAs(user: { sub: string; username: string } | null) {
    const { caller, cardFindUnique, commentFindMany, commentGroupBy, queryRaw } = makeRouter();
    cardFindUnique.mockResolvedValueOnce({ id: 'card-1' });
    commentFindMany.mockResolvedValueOnce([
      {
        id: parentId,
        content: 'top',
        createdAt: new Date('2026-05-03T00:00:00Z'),
        user: { id: 'u1', username: 'owner' },
      },
    ]);
    queryRaw.mockResolvedValueOnce([
      {
        id: aliceReplyId,
        parentId,
        content: 'alice review',
        createdAt: new Date('2026-05-03T01:00:00Z'),
        userId: aliceId,
        username: 'alice',
        safetyStatus: 'REVIEW',
      },
      {
        id: bobReplyId,
        parentId,
        content: 'bob pass',
        createdAt: new Date('2026-05-03T02:00:00Z'),
        userId: bobId,
        username: 'bob',
        safetyStatus: 'PASS',
      },
    ]);
    commentGroupBy.mockResolvedValueOnce([{ parentId, _count: { _all: 2 } }]);
    const ctxUser = user
      ? {
          sub: user.sub,
          username: user.username,
          role: 'user' as const,
          tokenVersion: 0,
          bannedAt: null,
        }
      : null;
    return caller(ctxUser).listForCard({ cardSlug: 'aurora-knight' });
  }

  it('includes safetyStatus on preview replies only for the author', async () => {
    const asAlice = await listAs({ sub: aliceId, username: 'alice' });
    const aliceView = asAlice[0]?.replies ?? [];
    expect(aliceView.find((reply) => reply.id === aliceReplyId)?.safetyStatus).toBe('review');
    expect(aliceView.find((reply) => reply.id === bobReplyId)?.safetyStatus).toBeUndefined();

    const asBob = await listAs({ sub: bobId, username: 'bob' });
    const bobView = asBob[0]?.replies ?? [];
    expect(bobView.find((reply) => reply.id === aliceReplyId)?.safetyStatus).toBeUndefined();
    expect(bobView.find((reply) => reply.id === bobReplyId)?.safetyStatus).toBe('pass');

    const asGuest = await listAs(null);
    const guestView = asGuest[0]?.replies ?? [];
    expect(guestView.every((reply) => reply.safetyStatus === undefined)).toBe(true);
  });
});
