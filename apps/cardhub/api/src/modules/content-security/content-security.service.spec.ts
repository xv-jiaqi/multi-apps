jest.mock('@sentry/node', () => {
  const actual = jest.requireActual('@sentry/node');
  if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) {
    throw new Error('@sentry/node mock expected an object');
  }
  return { ...actual, captureMessage: jest.fn(() => 'event-id') };
});

import * as Sentry from '@sentry/node';
import { APP_ERROR_CODES } from '@repo/shared';
import type { PrismaService } from '../prisma/prisma.service';
import {
  ContentSecurityService,
  MEDIA_SUBMIT_BUDGET_MS,
  aggregateTargetStatus,
} from './content-security.service';
import type { ContentSecurityEnv } from '../../config/content-security-env';
import type { WechatSecCheckClient } from './wechat-sec-check.client';

const NOW = Date.parse('2026-11-18T05:00:00.000Z');

function env(overrides: Partial<ContentSecurityEnv> = {}): ContentSecurityEnv {
  return {
    nodeEnv: 'test',
    envName: '',
    appId: '',
    appSecret: '',
    callbackToken: '',
    callbackMode: 'plain',
    encodingAesKey: '',
    testResult: null,
    testFault: null,
    credentialsConfigured: false,
    ...overrides,
  };
}

function actorRow(overrides: { openid?: string | null; seenAt?: Date | null } = {}) {
  return {
    wechatOpenid: overrides.openid === undefined ? 'o-1' : overrides.openid,
    miniappLastSeenAt:
      overrides.seenAt === undefined ? new Date(NOW - 10 * 60 * 1000) : overrides.seenAt,
    username: 'alice',
  };
}

function makeService(args: {
  env: ContentSecurityEnv;
  wechat?: WechatSecCheckClient;
  user?: ReturnType<typeof actorRow> | null;
}) {
  const contentSafetyCheckCreate = jest.fn().mockResolvedValue({ id: 'chk-1' });
  const contentSafetyCheckFindUnique = jest.fn();
  const contentSafetyCheckFindMany = jest.fn();
  const contentSafetyCheckUpdate = jest.fn().mockResolvedValue({});
  const contentSafetyCheckUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
  const listingUpdate = jest.fn().mockResolvedValue({});
  const userFindUnique = jest
    .fn()
    .mockResolvedValue(args.user === undefined ? actorRow() : args.user);

  const prisma = {
    user: { findUnique: userFindUnique, update: jest.fn().mockResolvedValue({}) },
    contentSafetyCheck: {
      create: contentSafetyCheckCreate,
      findUnique: contentSafetyCheckFindUnique,
      findMany: contentSafetyCheckFindMany,
      update: contentSafetyCheckUpdate,
      updateMany: contentSafetyCheckUpdateMany,
    },
    topic: { update: jest.fn().mockResolvedValue({}) },
    reply: { update: jest.fn().mockResolvedValue({}) },
    comment: { update: jest.fn().mockResolvedValue({}) },
    listing: { update: listingUpdate },
    report: { update: jest.fn().mockResolvedValue({}) },
  } as unknown as PrismaService;

  const service = new ContentSecurityService(prisma).useTestHooks({
    env: () => args.env,
    wechat: args.wechat,
    now: () => NOW,
  });

  return {
    service,
    prisma,
    contentSafetyCheckCreate,
    contentSafetyCheckFindUnique,
    contentSafetyCheckFindMany,
    contentSafetyCheckUpdate,
    contentSafetyCheckUpdateMany,
    listingUpdate,
    userFindUnique,
  };
}

function makeStatefulService(args: { env: ContentSecurityEnv; wechat?: WechatSecCheckClient }) {
  type CheckRow = {
    id: string;
    kind: string;
    result: string;
    targetType?: string | null;
    targetId?: string | null;
    traceId?: string | null;
    mediaUrl?: string | null;
    decidedAt?: Date | null;
    submitFailedAt?: Date | null;
  };
  const checks: CheckRow[] = [];
  let listingStatus: string | undefined;
  let nextId = 0;

  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(actorRow()),
      update: jest.fn().mockResolvedValue({}),
    },
    contentSafetyCheck: {
      create: jest.fn(async ({ data }: { data: Omit<CheckRow, 'id'> & { id?: string } }) => {
        const row: CheckRow = { ...data, id: data.id ?? `chk-${++nextId}` };
        checks.push(row);
        return row;
      }),
      findUnique: jest.fn(async ({ where }: { where: { id?: string; traceId?: string } }) => {
        return (
          checks.find(
            (row) =>
              (where.traceId !== undefined && row.traceId === where.traceId) ||
              (where.id !== undefined && row.id === where.id),
          ) ?? null
        );
      }),
      findMany: jest.fn(
        async ({ where }: { where: { targetType?: string; targetId?: string } }) => {
          return checks.filter(
            (row) =>
              (where.targetType === undefined || row.targetType === where.targetType) &&
              (where.targetId === undefined || row.targetId === where.targetId),
          );
        },
      ),
      update: jest.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<CheckRow> }) => {
          const row = checks.find((item) => item.id === where.id);
          if (!row) throw new Error('contentSafetyCheck not found');
          Object.assign(row, data);
          return row;
        },
      ),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { id?: string; traceId?: string; result?: string; kind?: string };
          data: Partial<CheckRow>;
        }) => {
          const matched = checks.filter((row) => {
            if (where.id !== undefined && row.id !== where.id) return false;
            if (where.traceId !== undefined && row.traceId !== where.traceId) return false;
            if (where.result !== undefined && row.result !== where.result) return false;
            if (where.kind !== undefined && row.kind !== where.kind) return false;
            return true;
          });
          for (const row of matched) Object.assign(row, data);
          return { count: matched.length };
        },
      ),
    },
    topic: { update: jest.fn().mockResolvedValue({}) },
    reply: { update: jest.fn().mockResolvedValue({}) },
    comment: { update: jest.fn().mockResolvedValue({}) },
    listing: {
      update: jest.fn(async ({ data }: { data: { safetyStatus: string } }) => {
        listingStatus = data.safetyStatus;
        return data;
      }),
    },
    report: { update: jest.fn().mockResolvedValue({}) },
  } as unknown as PrismaService;

  const service = new ContentSecurityService(prisma).useTestHooks({
    env: () => args.env,
    wechat: args.wechat,
    now: () => NOW,
  });

  return { service, checks, listingStatus: () => listingStatus, prisma };
}

describe('ContentSecurityService.evaluateWrite', () => {
  it('writes unchecked without calling WeChat when credentials are missing', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest.fn(),
    };
    const { service, contentSafetyCheckCreate } = makeService({
      env: env(),
      wechat,
    });

    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 3,
      texts: ['hello world'],
      targetType: 'TOPIC',
    });

    expect(decision).toMatchObject({ safetyStatus: 'UNCHECKED', textResult: 'unchecked' });
    expect(wechat.msgSecCheck).not.toHaveBeenCalled();
    expect(contentSafetyCheckCreate).not.toHaveBeenCalled();
  });

  it('rejects risky test-switch writes with CONTENT_BLOCKED and keeps a log', async () => {
    const { service, contentSafetyCheckCreate } = makeService({
      env: env({ testResult: 'risky' }),
    });

    await expect(
      service.evaluateWrite({
        actorId: 'u-alice',
        scene: 3,
        texts: ['blocked'],
        targetType: 'TOPIC',
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: '内容未通过审核，请修改后再试',
      cause: { appCode: APP_ERROR_CODES.CONTENT_BLOCKED },
    });

    const log = contentSafetyCheckCreate.mock.calls[0]?.[0]?.data;
    expect(log).toMatchObject({
      actorId: 'u-alice',
      actorUsername: 'alice',
      excerpt: 'blocked',
      result: 'risky',
      targetId: undefined,
    });
    expect(JSON.stringify(log)).not.toContain('testResult');
    expect(JSON.stringify(log)).not.toContain('WECHAT');
  });

  it('marks review when the test switch asks for review', async () => {
    const { service } = makeService({ env: env({ testResult: 'review' }) });
    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 2,
      texts: ['maybe'],
      targetType: 'COMMENT',
    });
    expect(decision.safetyStatus).toBe('REVIEW');
    expect(decision.textResult).toBe('review');
  });

  it('marks pass when the test switch asks for pass and there are no images', async () => {
    const { service } = makeService({ env: env({ testResult: 'pass' }) });
    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 3,
      texts: ['ok'],
      targetType: 'TOPIC',
    });
    expect(decision.safetyStatus).toBe('PASS');
  });

  it('keeps pending media in review even when text passes', async () => {
    const { service } = makeService({ env: env({ testResult: 'pass' }) });
    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 4,
      texts: ['see https://cdn.example/a.png'],
      imageUrls: ['https://cdn.example/b.jpg'],
      targetType: 'LISTING',
    });
    expect(decision.safetyStatus).toBe('REVIEW');
    expect(decision.pendingMedia).toEqual([
      'https://cdn.example/b.jpg',
      'https://cdn.example/a.png',
    ]);
  });

  it('uses WeChat when credentials and a fresh openid are present', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn().mockResolvedValue({ ok: true, suggest: 'pass' }),
      mediaCheckAsync: jest.fn(),
    };
    const { service } = makeService({
      env: env({
        appId: 'wx-app',
        appSecret: 'wx-secret',
        credentialsConfigured: true,
      }),
      wechat,
    });
    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 3,
      texts: ['ok'],
      targetType: 'TOPIC',
    });
    expect(decision.safetyStatus).toBe('PASS');
    expect(wechat.msgSecCheck).toHaveBeenCalledWith(
      expect.objectContaining({ openid: 'o-1', scene: 3, content: 'ok' }),
    );
  });

  it('stores unchecked when credentials exist but openid is stale', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest.fn(),
    };
    const { service } = makeService({
      env: env({
        appId: 'wx-app',
        appSecret: 'wx-secret',
        credentialsConfigured: true,
      }),
      wechat,
      user: actorRow({ seenAt: new Date(NOW - 3 * 60 * 60 * 1000) }),
    });
    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 3,
      texts: ['ok'],
      targetType: 'TOPIC',
    });
    expect(decision.safetyStatus).toBe('UNCHECKED');
    expect(wechat.msgSecCheck).not.toHaveBeenCalled();
  });

  it('fails closed when the test switch is set in production', async () => {
    const { service, contentSafetyCheckCreate } = makeService({
      env: env({ nodeEnv: 'production', testResult: 'pass' }),
    });
    await expect(
      service.evaluateWrite({
        actorId: 'u-alice',
        scene: 3,
        texts: ['ok'],
        targetType: 'TOPIC',
      }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(contentSafetyCheckCreate).not.toHaveBeenCalled();
  });
});

describe('ContentSecurityService.finalizeWrite and media callback', () => {
  it('records a text check for unchecked writes and skips media submit', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest.fn(),
    };
    const { service, contentSafetyCheckCreate } = makeService({ env: env(), wechat });
    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 4,
      texts: ['note'],
      imageUrls: ['https://cdn.example/a.png'],
      targetType: 'LISTING',
    });
    const finalStatus = await service.finalizeWrite({
      decision,
      currentStatus: decision.safetyStatus,
      actorId: 'u-alice',
      targetType: 'LISTING',
      targetId: 'listing-1',
      scene: 4,
    });
    expect(finalStatus).toBe('UNCHECKED');
    expect(contentSafetyCheckCreate).toHaveBeenCalledTimes(1);
    expect(contentSafetyCheckCreate.mock.calls[0]?.[0]?.data).toMatchObject({
      targetId: 'listing-1',
      result: 'unchecked',
      actorUsername: 'alice',
    });
    expect(wechat.mediaCheckAsync).not.toHaveBeenCalled();
  });

  it('keeps a listing out of miniapp until a pass callback', async () => {
    const {
      service,
      contentSafetyCheckCreate,
      contentSafetyCheckFindUnique,
      contentSafetyCheckFindMany,
      contentSafetyCheckUpdate,
      listingUpdate,
    } = makeService({ env: env({ testResult: 'pass' }) });

    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 4,
      texts: ['note'],
      imageUrls: ['https://cdn.example/a.png'],
      targetType: 'LISTING',
    });
    expect(decision.safetyStatus).toBe('REVIEW');

    contentSafetyCheckFindMany.mockResolvedValueOnce([
      { kind: 'TEXT', result: 'pass', traceId: null, submitFailedAt: null },
      { kind: 'IMAGE', result: 'pending', traceId: 'tr-x', submitFailedAt: null },
    ]);
    await service.finalizeWrite({
      decision,
      currentStatus: decision.safetyStatus,
      actorId: 'u-alice',
      targetType: 'LISTING',
      targetId: 'listing-1',
      scene: 4,
    });
    expect(listingUpdate).toHaveBeenLastCalledWith({
      where: { id: 'listing-1' },
      data: { safetyStatus: 'REVIEW' },
    });
    const mediaLog = contentSafetyCheckCreate.mock.calls.find(
      (call) => call[0]?.data?.kind === 'IMAGE',
    )?.[0]?.data;
    expect(mediaLog?.result).toBe('pending');
    const assignedTraceId = contentSafetyCheckUpdate.mock.calls[0]?.[0]?.data?.traceId as
      | string
      | undefined;
    expect(typeof assignedTraceId).toBe('string');

    contentSafetyCheckFindUnique.mockResolvedValue({
      id: 'chk-1',
      kind: 'IMAGE',
      targetType: 'LISTING',
      targetId: 'listing-1',
      traceId: assignedTraceId,
    });
    contentSafetyCheckFindMany.mockResolvedValueOnce([
      { kind: 'TEXT', result: 'pass' },
      { kind: 'IMAGE', result: 'pass' },
    ]);
    await service.handleMediaCallback({ traceId: assignedTraceId!, suggest: 'pass' });
    expect(listingUpdate).toHaveBeenLastCalledWith({
      where: { id: 'listing-1' },
      data: { safetyStatus: 'PASS' },
    });
  });

  it('does not mark a post public when a later image fails submission and an earlier one later passes', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn().mockResolvedValue({ ok: true, suggest: 'pass' }),
      mediaCheckAsync: jest
        .fn()
        .mockResolvedValueOnce({ ok: true, traceId: 'tr-a' })
        .mockResolvedValue({ ok: false, reason: 'http', errcode: null }),
    };
    const { service, listingStatus } = makeStatefulService({
      env: env({
        testResult: 'pass',
        credentialsConfigured: true,
        appId: 'wx-test',
        appSecret: 'secret',
      }),
      wechat,
    });

    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 3,
      texts: ['hello'],
      imageUrls: ['https://cdn.example/a.png', 'https://cdn.example/b.png'],
      targetType: 'LISTING',
    });
    expect(decision.safetyStatus).toBe('REVIEW');
    expect(decision.pendingMedia).toEqual([
      'https://cdn.example/a.png',
      'https://cdn.example/b.png',
    ]);

    await service
      .finalizeWrite({
        decision,
        currentStatus: decision.safetyStatus,
        actorId: 'u-alice',
        targetType: 'LISTING',
        targetId: 'listing-2',
        scene: 3,
      })
      .catch(() => undefined);

    const submitted = wechat.mediaCheckAsync as jest.Mock;
    expect(submitted).toHaveBeenCalled();
    await service.handleMediaCallback({ traceId: 'tr-a', suggest: 'pass' });

    expect(listingStatus()).not.toBe('PASS');
  });

  it('does not let a later pass callback overwrite an already decided risky result', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest.fn().mockResolvedValue({ ok: true, traceId: 'tr-only' }),
    };
    const { service, listingStatus } = makeStatefulService({
      env: env({
        testResult: 'pass',
        credentialsConfigured: true,
        appId: 'wx-test',
        appSecret: 'secret',
      }),
      wechat,
    });

    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 4,
      texts: ['note'],
      imageUrls: ['https://cdn.example/a.png'],
      targetType: 'LISTING',
    });
    await service.finalizeWrite({
      decision,
      currentStatus: decision.safetyStatus,
      actorId: 'u-alice',
      targetType: 'LISTING',
      targetId: 'listing-3',
      scene: 4,
    });

    await service.handleMediaCallback({ traceId: 'tr-only', suggest: 'risky' });
    expect(listingStatus()).toBe('RISKY');
    await service.handleMediaCallback({ traceId: 'tr-only', suggest: 'pass' });
    expect(listingStatus()).toBe('RISKY');
  });
});

const FAILURE_EVENT = 'content_security_check_failed';

function credentialEnv(overrides: Partial<ContentSecurityEnv> = {}): ContentSecurityEnv {
  return env({
    appId: 'wx-app',
    appSecret: 'wx-secret',
    credentialsConfigured: true,
    ...overrides,
  });
}

function captureMessage(): jest.Mock {
  return jest.mocked(Sentry.captureMessage);
}

describe('ContentSecurityService text check failures (CH-254 AC8-7)', () => {
  const SECRET_TEXT = '正文不能进日志';

  beforeEach(() => captureMessage().mockClear());

  it.each([
    { reason: 'errcode', errcode: 87014 },
    { reason: 'http', errcode: null },
    { reason: 'malformed', errcode: null },
    { reason: 'timeout', errcode: null },
  ] as const)(
    'saves as unchecked after a $reason failure, with one log and one Sentry event',
    async ({ reason, errcode }) => {
      const logs: Array<{ message: string; payload: Record<string, unknown> }> = [];
      const wechat: WechatSecCheckClient = {
        msgSecCheck: jest.fn().mockResolvedValue({ ok: false, reason, errcode }),
        mediaCheckAsync: jest.fn(),
      };
      const { service } = makeService({ env: credentialEnv(), wechat });
      service.useTestHooks({ log: (_level, message, payload) => logs.push({ message, payload }) });

      const decision = await service.evaluateWrite({
        actorId: 'u-alice',
        scene: 3,
        texts: [SECRET_TEXT],
        targetType: 'TOPIC',
      });

      expect(decision).toMatchObject({ safetyStatus: 'UNCHECKED', textResult: 'unchecked' });
      const failures = logs.filter((log) => log.payload.event === FAILURE_EVENT);
      expect(failures).toHaveLength(1);
      expect(failures[0]?.payload).toMatchObject({ stage: 'text', scene: 3, reason, errcode });
      expect(JSON.stringify(failures)).not.toContain(SECRET_TEXT);
      expect(JSON.stringify(failures)).not.toContain('o-1');
      expect(captureMessage()).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(captureMessage().mock.calls)).not.toContain(SECRET_TEXT);
      expect(JSON.stringify(captureMessage().mock.calls)).not.toContain('o-1');
    },
  );

  it('still rejects risky text with CONTENT_BLOCKED', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn().mockResolvedValue({ ok: true, suggest: 'risky' }),
      mediaCheckAsync: jest.fn(),
    };
    const { service } = makeService({ env: credentialEnv(), wechat });
    await expect(
      service.evaluateWrite({ actorId: 'u-alice', scene: 3, texts: ['x'], targetType: 'TOPIC' }),
    ).rejects.toMatchObject({ cause: { appCode: APP_ERROR_CODES.CONTENT_BLOCKED } });
    expect(captureMessage()).not.toHaveBeenCalled();
  });

  describe('with a 5 s budget for the whole write', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('gives up at 5 s even when WeChat never answers', async () => {
      const wechat: WechatSecCheckClient = {
        msgSecCheck: jest.fn(() => new Promise<never>(() => undefined)),
        mediaCheckAsync: jest.fn(),
      };
      const { service } = makeService({ env: credentialEnv(), wechat });
      let settled: unknown = 'pending';
      const write = service
        .evaluateWrite({ actorId: 'u-alice', scene: 3, texts: ['x'], targetType: 'TOPIC' })
        .then((decision) => {
          settled = decision.safetyStatus;
        });
      await jest.advanceTimersByTimeAsync(4_999);
      expect(settled).toBe('pending');
      await jest.advanceTimersByTimeAsync(1);
      await write;
      expect(settled).toBe('UNCHECKED');
      expect(captureMessage()).toHaveBeenCalledTimes(1);
    });

    it('counts every chunk against the same budget', async () => {
      const wechat: WechatSecCheckClient = {
        msgSecCheck: jest.fn(
          () =>
            new Promise((resolve) => {
              setTimeout(() => resolve({ ok: true, suggest: 'pass' }), 3_000);
            }),
        ),
        mediaCheckAsync: jest.fn(),
      };
      const { service } = makeService({ env: credentialEnv(), wechat });
      let settled: unknown = 'pending';
      const write = service
        .evaluateWrite({
          actorId: 'u-alice',
          scene: 3,
          texts: ['a'.repeat(2500), 'b'],
          targetType: 'TOPIC',
        })
        .then((decision) => {
          settled = decision.safetyStatus;
        });
      await jest.advanceTimersByTimeAsync(5_000);
      await write;
      expect(settled).toBe('UNCHECKED');
      expect(wechat.msgSecCheck).toHaveBeenCalledTimes(2);
    });
  });

  it.each(['text_timeout', 'text_errcode'] as const)(
    'injects a %s failure from the test switch without calling WeChat',
    async (testFault) => {
      const logs: Array<Record<string, unknown>> = [];
      const wechat: WechatSecCheckClient = { msgSecCheck: jest.fn(), mediaCheckAsync: jest.fn() };
      const { service } = makeService({
        env: env({ testFault }),
        wechat,
        user: actorRow({ openid: null }),
      });
      service.useTestHooks({ log: (_level, _message, payload) => logs.push(payload) });
      const decision = await service.evaluateWrite({
        actorId: 'u-alice',
        scene: 2,
        texts: ['x'],
        targetType: 'COMMENT',
      });
      expect(decision.safetyStatus).toBe('UNCHECKED');
      expect(wechat.msgSecCheck).not.toHaveBeenCalled();
      expect(logs.filter((log) => log.event === FAILURE_EVENT)).toHaveLength(1);
      expect(captureMessage()).toHaveBeenCalledTimes(1);
    },
  );
});

describe('ContentSecurityService media submit failures (CH-254 AC8-9)', () => {
  beforeEach(() => captureMessage().mockClear());

  async function writeListing(args: {
    service: ContentSecurityService;
    images: string[];
    targetId: string;
  }) {
    const decision = await args.service.evaluateWrite({
      actorId: 'u-alice',
      scene: 4,
      texts: ['note'],
      imageUrls: args.images,
      targetType: 'LISTING',
    });
    return args.service.finalizeWrite({
      decision,
      currentStatus: decision.safetyStatus,
      actorId: 'u-alice',
      targetType: 'LISTING',
      targetId: args.targetId,
      scene: 4,
    });
  }

  it('retries a failed submit once, then keeps the row pending and the listing unchecked', async () => {
    const logs: Array<Record<string, unknown>> = [];
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest
        .fn()
        .mockResolvedValue({ ok: false, reason: 'errcode', errcode: 45009 }),
    };
    const { service, checks, listingStatus } = makeStatefulService({
      env: credentialEnv({ testResult: 'pass' }),
      wechat,
    });
    service.useTestHooks({ log: (_level, _message, payload) => logs.push(payload) });

    const finalStatus = await writeListing({
      service,
      images: ['https://cdn.example/a.png'],
      targetId: 'listing-f1',
    });

    expect(wechat.mediaCheckAsync).toHaveBeenCalledTimes(2);
    const image = checks.find((row) => row.kind === 'IMAGE');
    expect(image).toMatchObject({ result: 'pending' });
    expect(image?.traceId ?? null).toBeNull();
    expect(image?.submitFailedAt).toBeInstanceOf(Date);
    expect(listingStatus()).toBe('UNCHECKED');
    // The caller answers and notifies from this value, not from the status the row was created with.
    expect(finalStatus).toBe('UNCHECKED');
    expect(finalStatus).toBe(listingStatus());
    const failures = logs.filter((log) => log.event === FAILURE_EVENT);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ stage: 'media_submit', reason: 'errcode', errcode: 45009 });
    expect(JSON.stringify(failures)).not.toContain('o-1');
    expect(captureMessage()).toHaveBeenCalledTimes(1);
  });

  it('keeps a listing unchecked when one of three images fails, even after the others pass', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest.fn(async ({ mediaUrl }: { mediaUrl: string }) =>
        mediaUrl.endsWith('b.png')
          ? { ok: false as const, reason: 'http' as const, errcode: null }
          : { ok: true as const, traceId: `tr-${mediaUrl.slice(-5, -4)}` },
      ),
    };
    const { service, listingStatus } = makeStatefulService({
      env: credentialEnv({ testResult: 'pass' }),
      wechat,
    });

    await writeListing({
      service,
      images: [
        'https://cdn.example/a.png',
        'https://cdn.example/b.png',
        'https://cdn.example/c.png',
      ],
      targetId: 'listing-f3',
    });
    // a and c are still waiting for their callback, which outranks b's failure.
    expect(listingStatus()).toBe('REVIEW');
    expect(captureMessage()).toHaveBeenCalledTimes(1);

    await service.handleMediaCallback({ traceId: 'tr-a', suggest: 'pass' });
    await service.handleMediaCallback({ traceId: 'tr-c', suggest: 'pass' });
    expect(listingStatus()).toBe('UNCHECKED');
  });

  it('records the trace id and reports nothing when the retry succeeds', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest
        .fn()
        .mockResolvedValueOnce({ ok: false, reason: 'timeout', errcode: null })
        .mockResolvedValueOnce({ ok: true, traceId: 'tr-retry' }),
    };
    const { service, checks, listingStatus } = makeStatefulService({
      env: credentialEnv({ testResult: 'pass' }),
      wechat,
    });
    await writeListing({ service, images: ['https://cdn.example/a.png'], targetId: 'listing-f4' });
    expect(checks.find((row) => row.kind === 'IMAGE')?.traceId).toBe('tr-retry');
    expect(checks.find((row) => row.kind === 'IMAGE')?.submitFailedAt ?? null).toBeNull();
    expect(listingStatus()).toBe('REVIEW');
    expect(captureMessage()).not.toHaveBeenCalled();
  });

  it('injects media_submit_failed from the test switch without calling WeChat', async () => {
    const wechat: WechatSecCheckClient = { msgSecCheck: jest.fn(), mediaCheckAsync: jest.fn() };
    const { service, listingStatus } = makeStatefulService({
      env: env({ testResult: 'pass', testFault: 'media_submit_failed' }),
      wechat,
    });
    await writeListing({ service, images: ['https://cdn.example/a.png'], targetId: 'listing-f5' });
    expect(wechat.mediaCheckAsync).not.toHaveBeenCalled();
    expect(listingStatus()).toBe('UNCHECKED');
    expect(captureMessage()).toHaveBeenCalledTimes(1);
  });
});

describe('media submit failures must not lower REVIEW (CH-254 review #1)', () => {
  function deferred<T>() {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  it('scenario A: an edit adds an image that fails while an earlier image awaits its callback', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest.fn(async ({ mediaUrl }: { mediaUrl: string }) =>
        mediaUrl.endsWith('b.png')
          ? { ok: false as const, reason: 'http' as const, errcode: null }
          : { ok: true as const, traceId: `tr-a-${Math.random()}` },
      ),
    };
    const { service, listingStatus } = makeStatefulService({
      env: credentialEnv({ testResult: 'pass' }),
      wechat,
    });
    const first = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 3,
      texts: ['v1'],
      imageUrls: ['https://cdn.example/a.png'],
      targetType: 'LISTING',
    });
    await service.finalizeWrite({
      decision: first,
      currentStatus: first.safetyStatus,
      actorId: 'u-alice',
      targetType: 'LISTING',
      targetId: 'listing-edit',
      scene: 3,
    });
    expect(listingStatus()).toBe('REVIEW');

    const edit = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 3,
      texts: ['v2'],
      imageUrls: ['https://cdn.example/a.png', 'https://cdn.example/b.png'],
      targetType: 'LISTING',
    });
    await service.finalizeWrite({
      decision: edit,
      currentStatus: edit.safetyStatus,
      actorId: 'u-alice',
      targetType: 'LISTING',
      targetId: 'listing-edit',
      scene: 3,
      previousStatus: 'REVIEW',
    });
    expect(listingStatus()).toBe('REVIEW');
  });

  it('scenario B: a callback that lands while another image is still being submitted', async () => {
    const slowB = deferred<{ ok: true; traceId: string }>();
    let statusDuringSubmit: string | undefined;
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest.fn(async ({ mediaUrl }: { mediaUrl: string }) => {
        if (mediaUrl.endsWith('a.png')) return { ok: true as const, traceId: 'tr-race-a' };
        await state.service.handleMediaCallback({ traceId: 'tr-race-a', suggest: 'pass' });
        statusDuringSubmit = state.listingStatus();
        return slowB.promise;
      }),
    };
    const state = makeStatefulService({ env: credentialEnv({ testResult: 'pass' }), wechat });
    const service = state.service;
    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 3,
      texts: ['race'],
      imageUrls: ['https://cdn.example/a.png', 'https://cdn.example/b.png'],
      targetType: 'LISTING',
    });
    const finalize = service.finalizeWrite({
      decision,
      currentStatus: decision.safetyStatus,
      actorId: 'u-alice',
      targetType: 'LISTING',
      targetId: 'listing-race',
      scene: 3,
    });
    await new Promise((resolve) => setImmediate(resolve));
    slowB.resolve({ ok: true, traceId: 'tr-race-b' });
    await finalize;
    expect(statusDuringSubmit).toBe('REVIEW');
    expect(state.listingStatus()).toBe('REVIEW');
    await service.handleMediaCallback({ traceId: 'tr-race-b', suggest: 'pass' });
    expect(state.listingStatus()).toBe('PASS');
  });

  it('keeps RISKY after an edit whose new image fails', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest.fn().mockResolvedValue({ ok: false, reason: 'http', errcode: null }),
    };
    const { service, checks, listingStatus } = makeStatefulService({
      env: credentialEnv({ testResult: 'pass' }),
      wechat,
    });
    checks.push({
      id: 'old-risky',
      kind: 'IMAGE',
      result: 'risky',
      targetType: 'LISTING',
      targetId: 'listing-risky',
      traceId: 'tr-old',
    });
    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 3,
      texts: ['edit'],
      imageUrls: ['https://cdn.example/b.png'],
      targetType: 'LISTING',
    });
    const finalStatus = await service.finalizeWrite({
      decision,
      currentStatus: decision.safetyStatus,
      actorId: 'u-alice',
      targetType: 'LISTING',
      targetId: 'listing-risky',
      scene: 3,
      previousStatus: 'RISKY',
    });
    expect(listingStatus()).toBe('RISKY');
    expect(finalStatus).toBe('RISKY');
  });

  it('keeps a previous REVIEW even when no row backs it', async () => {
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest.fn().mockResolvedValue({ ok: false, reason: 'http', errcode: null }),
    };
    const { service, listingStatus } = makeStatefulService({
      env: credentialEnv({ testResult: 'pass' }),
      wechat,
    });
    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 3,
      texts: ['edit'],
      imageUrls: ['https://cdn.example/b.png'],
      targetType: 'LISTING',
    });
    const finalStatus = await service.finalizeWrite({
      decision,
      currentStatus: decision.safetyStatus,
      actorId: 'u-alice',
      targetType: 'LISTING',
      targetId: 'listing-held',
      scene: 3,
      previousStatus: 'REVIEW',
    });
    expect(listingStatus()).toBe('REVIEW');
    expect(finalStatus).toBe('REVIEW');
  });
});

describe('aggregateTargetStatus', () => {
  it('stays in review while any image is pending', () => {
    expect(
      aggregateTargetStatus([
        { kind: 'TEXT', result: 'pass' },
        { kind: 'IMAGE', result: 'pending', traceId: 'tr-1' },
      ]),
    ).toBe('REVIEW');
  });

  it('treats an image marked submit-failed as unchecked once nothing awaits a callback', () => {
    expect(
      aggregateTargetStatus([
        { kind: 'TEXT', result: 'pass', traceId: null, submitFailedAt: null },
        { kind: 'IMAGE', result: 'pass', traceId: 'tr-a', submitFailedAt: null },
        { kind: 'IMAGE', result: 'pending', traceId: null, submitFailedAt: new Date() },
      ]),
    ).toBe('UNCHECKED');
  });

  it('keeps review while an image awaits its callback, even next to a failed submit', () => {
    expect(
      aggregateTargetStatus([
        { kind: 'IMAGE', result: 'pending', traceId: 'tr-a', submitFailedAt: null },
        { kind: 'IMAGE', result: 'pending', traceId: null, submitFailedAt: new Date() },
      ]),
    ).toBe('REVIEW');
  });

  it('keeps review for an image not submitted yet (no trace id, no failure mark)', () => {
    expect(
      aggregateTargetStatus([
        { kind: 'IMAGE', result: 'pass', traceId: 'tr-a', submitFailedAt: null },
        { kind: 'IMAGE', result: 'pending', traceId: null, submitFailedAt: null },
      ]),
    ).toBe('REVIEW');
  });

  it('keeps review ahead of a failed submit', () => {
    expect(
      aggregateTargetStatus([
        { kind: 'TEXT', result: 'review', traceId: null, submitFailedAt: null },
        { kind: 'IMAGE', result: 'pending', traceId: null, submitFailedAt: new Date() },
      ]),
    ).toBe('REVIEW');
  });
});

describe('ContentSecurityService.recordMiniappVisit', () => {
  const configured = env({
    appId: 'wx-app',
    appSecret: 'wx-secret',
    credentialsConfigured: true,
  });

  it('stores openid and last-seen time after a successful code exchange', async () => {
    const { service, prisma } = makeService({ env: configured });
    const logs: { level: string; message: string; payload: Record<string, unknown> }[] = [];
    let calls = 0;
    service.useTestHooks({
      code2Session: async () => {
        calls += 1;
        return { ok: true, openid: 'o-from-wechat' };
      },
      log: (level, message, payload) => {
        logs.push({ level, message, payload });
      },
    });

    await service.recordMiniappVisit({ userId: 'user-1', code: 'js-code-1' });

    expect(calls).toBe(1);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { wechatOpenid: 'o-from-wechat', miniappLastSeenAt: new Date(NOW) },
    });
    expect(logs.some((entry) => entry.payload.event === 'miniapp_visit_recorded')).toBe(true);
    expect(JSON.stringify(logs)).not.toMatch(/session_key|wx-secret|js-code-1/i);
  });

  it('returns MINIAPP_NOT_CONFIGURED without calling WeChat or writing the user', async () => {
    const { service, prisma } = makeService({ env: env() });
    let calls = 0;
    service.useTestHooks({
      code2Session: async () => {
        calls += 1;
        return { ok: true, openid: 'o-from-wechat' };
      },
    });

    await expect(
      service.recordMiniappVisit({ userId: 'user-1', code: 'js-code-1' }),
    ).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      cause: { appCode: APP_ERROR_CODES.MINIAPP_NOT_CONFIGURED },
    });
    expect(calls).toBe(0);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('logs a failed exchange once, does not write the user, and hides WeChat text', async () => {
    const { service, prisma } = makeService({ env: configured });
    const logs: { level: string; message: string; payload: Record<string, unknown> }[] = [];
    let calls = 0;
    service.useTestHooks({
      code2Session: async () => {
        calls += 1;
        return { ok: false, errcode: 40163, reason: 'invalid' };
      },
      log: (level, message, payload) => {
        logs.push({ level, message, payload });
      },
    });

    const error = await service
      .recordMiniappVisit({ userId: 'user-1', code: 'js-code-1' })
      .catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({
      code: 'BAD_GATEWAY',
      cause: { appCode: APP_ERROR_CODES.BAD_GATEWAY },
    });
    const message = error instanceof Error ? error.message : '';
    expect(message).toBe('服务暂时不可用，请稍后再试');
    expect(message).not.toMatch(/session_key|40163|js-code|wx-secret|WeChat/i);
    expect(calls).toBe(1);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(logs).toEqual([
      {
        level: 'warn',
        message: 'miniapp code2Session failed',
        payload: {
          event: 'miniapp_code2session_failed',
          userId: 'user-1',
          errcode: 40163,
          reason: 'invalid',
        },
      },
    ]);
    expect(JSON.stringify(logs)).not.toMatch(/session_key|wx-secret|js-code-1/i);
  });

  it('ignores a client-supplied openid: no code means no write, no WeChat call, and no error', async () => {
    const { service, prisma } = makeService({ env: configured });
    const logs: { message: string; payload: Record<string, unknown> }[] = [];
    let calls = 0;
    service.useTestHooks({
      code2Session: async () => {
        calls += 1;
        return { ok: true, openid: 'o-from-wechat' };
      },
      log: (_level, message, payload) => logs.push({ message, payload }),
    });

    await expect(service.recordMiniappVisit({ userId: 'user-1' })).resolves.toBeUndefined();
    expect(calls).toBe(0);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(logs).toEqual([
      {
        message: 'miniapp visit skipped without code',
        payload: { event: 'miniapp_visit_skipped_no_code', userId: 'user-1' },
      },
    ]);
  });

  it('returns BAD_GATEWAY on a code2Session timeout, does not write, and hides secrets', async () => {
    const { service, prisma } = makeService({ env: configured });
    const logs: { level: string; message: string; payload: Record<string, unknown> }[] = [];
    let calls = 0;
    service.useTestHooks({
      code2Session: async () => {
        calls += 1;
        return { ok: false, errcode: null, reason: 'timeout' };
      },
      log: (level, message, payload) => {
        logs.push({ level, message, payload });
      },
    });

    const error = await service
      .recordMiniappVisit({ userId: 'user-1', code: 'js-code-1' })
      .catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({
      code: 'BAD_GATEWAY',
      cause: { appCode: APP_ERROR_CODES.BAD_GATEWAY },
    });
    const message = error instanceof Error ? error.message : '';
    expect(message).toBe('服务暂时不可用，请稍后再试');
    expect(message).not.toMatch(/session_key|js-code|wx-secret|WeChat|Timeout/i);
    expect(calls).toBe(1);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(logs).toEqual([
      {
        level: 'warn',
        message: 'miniapp code2Session failed',
        payload: {
          event: 'miniapp_code2session_failed',
          userId: 'user-1',
          errcode: null,
          reason: 'timeout',
        },
      },
    ]);
    expect(JSON.stringify(logs)).not.toMatch(/session_key|wx-secret|js-code-1/i);
  });

  it('returns MINIAPP_NOT_CONFIGURED when appSecret is missing, without calling WeChat or writing', async () => {
    const { service, prisma } = makeService({
      env: env({ appId: 'wx-app', appSecret: '', credentialsConfigured: false }),
    });
    let calls = 0;
    service.useTestHooks({
      code2Session: async () => {
        calls += 1;
        return { ok: true, openid: 'o-from-wechat' };
      },
    });

    await expect(
      service.recordMiniappVisit({ userId: 'user-1', code: 'js-code-1' }),
    ).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      cause: { appCode: APP_ERROR_CODES.MINIAPP_NOT_CONFIGURED },
    });
    expect(calls).toBe(0);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});

describe('ContentSecurityService fault switch outside staging (CH-254 review ruling)', () => {
  it.each(['text_timeout', 'text_errcode', 'media_submit_failed'] as const)(
    'refuses %s with PRECONDITION_FAILED on a production config and never calls WeChat',
    async (fault) => {
      const wechat: WechatSecCheckClient = {
        msgSecCheck: jest.fn(),
        mediaCheckAsync: jest.fn(),
      };
      const { service } = makeService({
        env: credentialEnv({ nodeEnv: 'production', envName: 'prod', testFault: fault }),
        wechat,
      });
      await expect(
        service.evaluateWrite({
          actorId: 'u-alice',
          scene: 3,
          texts: ['hello'],
          imageUrls: ['https://cdn.example/a.png'],
          targetType: 'LISTING',
        }),
      ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
      expect(wechat.msgSecCheck).not.toHaveBeenCalled();
      expect(wechat.mediaCheckAsync).not.toHaveBeenCalled();
    },
  );
});

describe('media submit total budget (CH-254 review)', () => {
  afterEach(() => jest.useRealTimers());

  it('gives up on every image once the budget is spent, instead of 10 s per attempt', async () => {
    jest.useFakeTimers();
    captureMessage().mockClear();
    const signals: AbortSignal[] = [];
    const wechat: WechatSecCheckClient = {
      msgSecCheck: jest.fn(),
      mediaCheckAsync: jest.fn(
        ({ signal }: { signal?: AbortSignal }) =>
          new Promise((resolve) => {
            if (signal) signals.push(signal);
            signal?.addEventListener('abort', () =>
              resolve({ ok: false, reason: 'timeout', errcode: null }),
            );
          }),
      ),
    };
    const { service, checks, listingStatus } = makeStatefulService({
      env: credentialEnv({ testResult: 'pass' }),
      wechat,
    });
    const decision = await service.evaluateWrite({
      actorId: 'u-alice',
      scene: 3,
      texts: ['three'],
      imageUrls: [
        'https://cdn.example/a.png',
        'https://cdn.example/b.png',
        'https://cdn.example/c.png',
      ],
      targetType: 'LISTING',
    });
    let settled = false;
    const finalize = service
      .finalizeWrite({
        decision,
        currentStatus: decision.safetyStatus,
        actorId: 'u-alice',
        targetType: 'LISTING',
        targetId: 'listing-budget',
        scene: 3,
      })
      .then(() => {
        settled = true;
      });
    await jest.advanceTimersByTimeAsync(MEDIA_SUBMIT_BUDGET_MS - 1);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await finalize;
    expect(wechat.mediaCheckAsync).toHaveBeenCalledTimes(1);
    expect(signals).toHaveLength(1);
    const images = checks.filter((row) => row.kind === 'IMAGE');
    expect(images).toHaveLength(3);
    expect(images.every((row) => row.submitFailedAt instanceof Date)).toBe(true);
    expect(listingStatus()).toBe('UNCHECKED');
    const mediaReports = captureMessage().mock.calls.filter((call: unknown[]) =>
      JSON.stringify(call[1]).includes('"stage":"media_submit"'),
    );
    expect(mediaReports).toHaveLength(3);
  });
});
