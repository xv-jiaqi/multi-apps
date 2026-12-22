import { APP_ERROR_CODES } from '@repo/shared';
import { TrpcBase } from './trpc/trpc-base';
import type { TrpcContext } from './trpc/context';
import type { PrismaService } from './modules/prisma/prisma.service';
import { stubContentSecurity } from './modules/content-security/content-security.test-stub';
import { CommentsRouter } from './modules/comments/comments.router';
import { ForumRouter } from './modules/forum/forum.router';
import { ListingsRouter } from './modules/listings/listings.router';
import { ReportsRouter } from './modules/reports/reports.router';
import { UploadsRouter } from './modules/uploads/uploads.router';

const BANNED_AT = new Date('2026-12-01T00:00:00.000Z');
const ID = '11111111-1111-4111-8111-111111111111';

type SessionUser = NonNullable<TrpcContext['user']>;

function session(overrides: Partial<SessionUser>): SessionUser {
  return {
    sub: 'u-admin',
    username: 'admin',
    role: 'admin',
    tokenVersion: 0,
    bannedAt: null,
    ...overrides,
  };
}

const bannedAdmin = session({ bannedAt: BANNED_AT });
const activeAdmin = session({});
const bannedMember = session({ sub: 'u-banned', role: 'user', bannedAt: BANNED_AT });

function context(user: SessionUser | null) {
  return {
    req: {} as never,
    res: {} as never,
    user,
    userRateLimit: { hit: async () => ({ limited: false as const }) } as never,
  };
}

function makePrisma() {
  const fns = {
    userFindUnique: jest.fn(),
    commentFindUnique: jest.fn(),
    commentDelete: jest.fn().mockResolvedValue({ id: ID }),
    topicFindUnique: jest.fn(),
    topicUpdate: jest.fn(),
    topicDelete: jest.fn().mockResolvedValue({ id: ID }),
    replyFindUnique: jest.fn(),
    replyDelete: jest.fn().mockResolvedValue({ id: ID }),
    listingFindUnique: jest.fn(),
    listingUpdate: jest.fn().mockResolvedValue({ id: ID }),
    reportFindMany: jest.fn().mockResolvedValue([]),
    reportFindUnique: jest.fn(),
    auditCreate: jest.fn().mockResolvedValue({ id: 'audit' }),
  };
  const prisma: Record<string, unknown> = {
    user: { findUnique: fns.userFindUnique, findMany: jest.fn().mockResolvedValue([]) },
    comment: { findUnique: fns.commentFindUnique, delete: fns.commentDelete },
    topic: {
      findUnique: fns.topicFindUnique,
      update: fns.topicUpdate,
      delete: fns.topicDelete,
    },
    reply: { findUnique: fns.replyFindUnique, delete: fns.replyDelete },
    listing: { findUnique: fns.listingFindUnique, update: fns.listingUpdate },
    report: { findMany: fns.reportFindMany, findUnique: fns.reportFindUnique },
    auditLog: { create: fns.auditCreate },
    $transaction: jest.fn(async (callback: (tx: unknown) => unknown) => callback(prisma)),
  };
  return { fns, prisma: prisma as unknown as PrismaService };
}

describe('adminProcedure and a banned admin (AC29-1)', () => {
  function caller(user: SessionUser | null) {
    const t = new TrpcBase();
    return t.router({ probe: t.adminProcedure.query(() => 'ok') }).createCaller(context(user));
  }

  it('rejects a banned admin with FORBIDDEN and USER_BANNED', async () => {
    await expect(caller(bannedAdmin).probe()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      cause: { appCode: APP_ERROR_CODES.USER_BANNED },
    });
  });

  it('lets an active admin through', async () => {
    await expect(caller(activeAdmin).probe()).resolves.toBe('ok');
  });

  it('still rejects a non-admin with FORBIDDEN, not USER_BANNED', async () => {
    await expect(caller(session({ role: 'user' })).probe()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      cause: { appCode: APP_ERROR_CODES.FORBIDDEN },
    });
  });
});

describe('inline admin bypasses and a banned admin (AC29-2)', () => {
  it("comments.delete refuses a banned admin on someone else's comment", async () => {
    const { fns, prisma } = makePrisma();
    fns.commentFindUnique.mockResolvedValue({ id: ID, userId: 'u-other', content: 'x' });
    fns.userFindUnique.mockResolvedValue({ role: 'admin', bannedAt: BANNED_AT });
    const caller = new CommentsRouter(new TrpcBase(), prisma, stubContentSecurity())
      .build()
      .createCaller(context(bannedAdmin));
    await expect(caller.delete({ id: ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(fns.commentDelete).not.toHaveBeenCalled();
  });

  it('comments.delete lets a banned admin delete their own comment', async () => {
    const { fns, prisma } = makePrisma();
    fns.commentFindUnique.mockResolvedValue({ id: ID, userId: 'u-admin', content: 'x' });
    const caller = new CommentsRouter(new TrpcBase(), prisma, stubContentSecurity())
      .build()
      .createCaller(context(bannedAdmin));
    await expect(caller.delete({ id: ID })).resolves.toEqual({ ok: true });
  });

  function forumCaller(prisma: PrismaService, user: SessionUser) {
    return new ForumRouter(new TrpcBase(), prisma, stubContentSecurity())
      .build()
      .createCaller(context(user));
  }

  it('forum.topics.setPinned refuses a banned admin', async () => {
    const { fns, prisma } = makePrisma();
    fns.userFindUnique.mockResolvedValue({ role: 'admin', bannedAt: BANNED_AT });
    await expect(
      forumCaller(prisma, bannedAdmin).topics.setPinned({ id: ID, pinned: true }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(fns.topicUpdate).not.toHaveBeenCalled();
  });

  it("forum.topics.delete refuses a banned admin on someone else's topic", async () => {
    const { fns, prisma } = makePrisma();
    fns.topicFindUnique.mockResolvedValue({ id: ID, userId: 'u-other', title: 't' });
    fns.userFindUnique.mockResolvedValue({ role: 'admin', bannedAt: BANNED_AT });
    await expect(forumCaller(prisma, bannedAdmin).topics.delete({ id: ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(fns.topicDelete).not.toHaveBeenCalled();
  });

  it('forum.topics.delete lets a banned admin delete their own topic', async () => {
    const { fns, prisma } = makePrisma();
    fns.topicFindUnique.mockResolvedValue({ id: ID, userId: 'u-admin', title: 't' });
    await expect(forumCaller(prisma, bannedAdmin).topics.delete({ id: ID })).resolves.toEqual({
      ok: true,
    });
  });

  it("forum.replies.delete refuses a banned admin on someone else's reply", async () => {
    const { fns, prisma } = makePrisma();
    fns.replyFindUnique.mockResolvedValue({ id: ID, userId: 'u-other', body: 'b' });
    fns.userFindUnique.mockResolvedValue({ role: 'admin', bannedAt: BANNED_AT });
    await expect(forumCaller(prisma, bannedAdmin).replies.delete({ id: ID })).rejects.toMatchObject(
      {
        code: 'FORBIDDEN',
      },
    );
    expect(fns.replyDelete).not.toHaveBeenCalled();
  });

  it('forum.replies.delete lets a banned admin delete their own reply', async () => {
    const { fns, prisma } = makePrisma();
    fns.replyFindUnique.mockResolvedValue({ id: ID, userId: 'u-admin', body: 'b' });
    await expect(forumCaller(prisma, bannedAdmin).replies.delete({ id: ID })).resolves.toEqual({
      ok: true,
    });
  });

  function listingsCaller(prisma: PrismaService, user: SessionUser) {
    return new ListingsRouter(new TrpcBase(), prisma, stubContentSecurity())
      .build()
      .createCaller(context(user));
  }

  it("listings.close refuses a banned admin on someone else's listing", async () => {
    const { fns, prisma } = makePrisma();
    fns.listingFindUnique.mockResolvedValue({
      id: ID,
      userId: 'u-other',
      status: 'OPEN',
      cardSlug: 'c',
    });
    fns.userFindUnique.mockResolvedValue({ role: 'admin', bannedAt: BANNED_AT });
    await expect(listingsCaller(prisma, bannedAdmin).close({ id: ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(fns.listingUpdate).not.toHaveBeenCalled();
  });

  it('listings.close lets a banned admin close their own listing', async () => {
    const { fns, prisma } = makePrisma();
    fns.listingFindUnique.mockResolvedValue({
      id: ID,
      userId: 'u-admin',
      status: 'OPEN',
      cardSlug: 'c',
    });
    await expect(listingsCaller(prisma, bannedAdmin).close({ id: ID })).resolves.toEqual({
      ok: true,
    });
  });

  function reportsCaller(prisma: PrismaService, user: SessionUser) {
    return new ReportsRouter(new TrpcBase(), prisma, stubContentSecurity())
      .build()
      .createCaller(context(user));
  }

  it('reports.list refuses a banned admin', async () => {
    const { fns, prisma } = makePrisma();
    fns.userFindUnique.mockResolvedValue({ id: 'u-admin', role: 'admin', bannedAt: BANNED_AT });
    await expect(reportsCaller(prisma, bannedAdmin).list({ limit: 1 })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(fns.reportFindMany).not.toHaveBeenCalled();
  });

  it('reports.resolve refuses a banned admin', async () => {
    const { fns, prisma } = makePrisma();
    fns.userFindUnique.mockResolvedValue({ id: 'u-admin', role: 'admin', bannedAt: BANNED_AT });
    await expect(
      reportsCaller(prisma, bannedAdmin).resolve({ id: ID, action: 'MARK_RESOLVED' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(fns.reportFindUnique).not.toHaveBeenCalled();
  });

  it('uploads.createPresignedPut refuses card uploads for a banned admin with USER_BANNED', async () => {
    const caller = new UploadsRouter(new TrpcBase())
      .build({ env: () => ({}) })
      .createCaller(context(bannedAdmin));
    await expect(
      caller.createPresignedPut({ purpose: 'card', contentType: 'image/png', size: 1024 }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      cause: { appCode: APP_ERROR_CODES.USER_BANNED },
    });
  });

  it('uploads.createPresignedPut still refuses a banned member', async () => {
    const caller = new UploadsRouter(new TrpcBase())
      .build({ env: () => ({}) })
      .createCaller(context(bannedMember));
    await expect(
      caller.createPresignedPut({ purpose: 'listing', contentType: 'image/png', size: 1024 }),
    ).rejects.toMatchObject({ cause: { appCode: APP_ERROR_CODES.USER_BANNED } });
  });
});
