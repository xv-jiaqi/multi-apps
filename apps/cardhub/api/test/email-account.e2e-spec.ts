import type { INestApplication } from '@nestjs/common';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { createTRPCClient, httpLink, TRPCClientError } from '@trpc/client';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import { EmailAccountService } from '../src/modules/auth/email-account.service';
import { hashEmailToken } from '../src/modules/auth/email-token';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { RedisService } from '../src/modules/redis/redis.service';
import type { AppRouter } from '../src/trpc/trpc.service';

const PASSWORD = 'correct-horse-310';
const NEXT_PASSWORD = 'next-horse-310-secret';

let sequence = 0;
function nextIdentity(label: string) {
  sequence += 1;
  const suffix = String(Date.now().toString(36)) + String(sequence.toString(36));
  return {
    email: label + '-' + suffix + '@cardhub.test',
    username: ('e' + suffix).slice(0, 24),
    password: PASSWORD,
  };
}

let ipCounter = Math.floor(Math.random() * 200_000_000);
function nextIp(): string {
  ipCounter += 1;
  return (
    '10.' +
    String(Math.floor(ipCounter / 65025) % 250) +
    '.' +
    String(Math.floor(ipCounter / 255) % 255) +
    '.' +
    String((ipCounter % 255) + 1)
  );
}

type Client = ReturnType<typeof createTRPCClient<AppRouter>>;

function errorInfo(error: unknown): { httpStatus: unknown; appCode: unknown; code: unknown } {
  if (error instanceof TRPCClientError) {
    const data: unknown = error.data;
    if (typeof data === 'object' && data !== null) {
      return {
        httpStatus: 'httpStatus' in data ? data.httpStatus : undefined,
        appCode: 'appCode' in data ? data.appCode : undefined,
        code: 'code' in data ? data.code : undefined,
      };
    }
  }
  throw error;
}

async function failureOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return errorInfo(error);
  }
  throw new Error('expected the call to fail');
}

function tokenFromLink(link: string): string {
  const token = new URL(link).searchParams.get('token');
  if (!token) throw new Error('mail link has no token');
  return token;
}

describe('CH-310 email verification and password reset (real tRPC client over HTTP)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let accounts: EmailAccountService;
  let baseUrl = '';
  const savedEnv = { NODE_ENV: process.env.NODE_ENV, MAIL_TRANSPORT: process.env.MAIL_TRANSPORT };

  function client(options: { token?: string; ip?: string; lang?: string } = {}): Client {
    const headers: Record<string, string> = { 'x-forwarded-for': options.ip ?? nextIp() };
    if (options.token) headers.authorization = 'Bearer ' + options.token;
    if (options.lang) headers['accept-language'] = options.lang;
    return createTRPCClient<AppRouter>({
      links: [httpLink({ url: baseUrl + '/trpc', headers })],
    });
  }

  function mailsTo(email: string) {
    return accounts.recordedMails().filter((mail) => mail.to === email);
  }

  async function register(identity: ReturnType<typeof nextIdentity>) {
    return client().auth.register.mutate(identity);
  }

  async function clearEmailLimit(email: string) {
    const key = createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
    await redis.client.del('cardhub:mailrl:v1:email60:' + key, 'cardhub:mailrl:v1:email1h:' + key);
  }

  beforeAll(async () => {
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = 'http://127.0.0.1:' + String(address.port);
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    accounts = app.get(EmailAccountService);
  });

  afterAll(async () => {
    await app?.close();
    if (savedEnv.MAIL_TRANSPORT === undefined) delete process.env.MAIL_TRANSPORT;
    else process.env.MAIL_TRANSPORT = savedEnv.MAIL_TRANSPORT;
  });

  it('AC310-8: registration sends one verification mail; users.me shows emailVerifiedAt null then the time', async () => {
    const identity = nextIdentity('reg');
    const registered = await register(identity);
    const mails = mailsTo(identity.email);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.purpose).toBe('VERIFY_EMAIL');
    expect(mails[0]?.link).toContain('/verify-email?token=');

    const before = await client({ token: registered.token }).users.me.query();
    expect(before.emailVerifiedAt).toBeNull();

    const token = tokenFromLink(mails[0]?.link ?? '');
    await expect(client().auth.verifyEmail.mutate({ token })).resolves.toEqual({ ok: true });

    const after = await client({ token: registered.token }).users.me.query();
    expect(typeof after.emailVerifiedAt).toBe('string');
    expect(new Date(after.emailVerifiedAt ?? '').toISOString()).toBe(after.emailVerifiedAt);

    const reused = await failureOf(client().auth.verifyEmail.mutate({ token }));
    expect(reused).toMatchObject({ httpStatus: 400, appCode: 'EMAIL_TOKEN_INVALID' });
  });

  it('AC310-8: registration still succeeds when mail is not configured (production + log transport)', async () => {
    const identity = nextIdentity('regprod');
    process.env.NODE_ENV = 'production';
    try {
      const registered = await register(identity);
      expect(typeof registered.token).toBe('string');
    } finally {
      process.env.NODE_ENV = savedEnv.NODE_ENV ?? 'test';
    }
    expect(mailsTo(identity.email)).toHaveLength(0);
    expect(await prisma.user.findUnique({ where: { email: identity.email } })).not.toBeNull();
  });

  it('AC310-1: only the sha256 is stored; expired, used and superseded tokens are EMAIL_TOKEN_INVALID', async () => {
    const identity = nextIdentity('tok');
    const registered = await register(identity);
    const first = tokenFromLink(mailsTo(identity.email)[0]?.link ?? '');
    const rows = await prisma.emailToken.findMany({ where: { userId: registered.user.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(hashEmailToken(first));
    expect(
      JSON.stringify(rows, (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
      ),
    ).not.toContain(first);
    const ttl = (rows[0]?.expiresAt.getTime() ?? 0) - (rows[0]?.createdAt.getTime() ?? 0);
    expect(ttl).toBeGreaterThan(15 * 60_000 - 5_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000);

    // Superseded by a newer verification token.
    await clearEmailLimit(identity.email);
    await client({ token: registered.token }).auth.requestEmailVerification.mutate();
    const second = tokenFromLink(mailsTo(identity.email)[1]?.link ?? '');
    expect(second).not.toBe(first);
    expect(await failureOf(client().auth.verifyEmail.mutate({ token: first }))).toMatchObject({
      appCode: 'EMAIL_TOKEN_INVALID',
    });

    // Expired.
    await prisma.emailToken.updateMany({
      where: { tokenHash: hashEmailToken(second) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await failureOf(client().auth.verifyEmail.mutate({ token: second }))).toMatchObject({
      appCode: 'EMAIL_TOKEN_INVALID',
    });

    // Reset: superseded, expired, used.
    await clearEmailLimit(identity.email);
    await client().auth.requestPasswordReset.mutate({ email: identity.email });
    const resetA = tokenFromLink(
      mailsTo(identity.email).filter((m) => m.purpose === 'RESET_PASSWORD')[0]?.link ?? '',
    );
    await clearEmailLimit(identity.email);
    await client().auth.requestPasswordReset.mutate({ email: identity.email });
    const resets = mailsTo(identity.email).filter((m) => m.purpose === 'RESET_PASSWORD');
    const resetB = tokenFromLink(resets[1]?.link ?? '');
    expect(
      await failureOf(
        client().auth.resetPassword.mutate({ token: resetA, newPassword: NEXT_PASSWORD }),
      ),
    ).toMatchObject({
      appCode: 'EMAIL_TOKEN_INVALID',
    });
    await prisma.emailToken.updateMany({
      where: { tokenHash: hashEmailToken(resetB) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(
      await failureOf(
        client().auth.resetPassword.mutate({ token: resetB, newPassword: NEXT_PASSWORD }),
      ),
    ).toMatchObject({
      appCode: 'EMAIL_TOKEN_INVALID',
    });
    expect(
      await failureOf(client().auth.verifyEmail.mutate({ token: 'not-a-real-token' })),
    ).toMatchObject({
      httpStatus: 400,
      appCode: 'EMAIL_TOKEN_INVALID',
    });
  });

  it('requestEmailVerification: ALREADY_VERIFIED after verification, UNAUTHORIZED when logged out', async () => {
    const identity = nextIdentity('already');
    const registered = await register(identity);
    const token = tokenFromLink(mailsTo(identity.email)[0]?.link ?? '');
    await client().auth.verifyEmail.mutate({ token });
    expect(
      await failureOf(client({ token: registered.token }).auth.requestEmailVerification.mutate()),
    ).toMatchObject({ httpStatus: 400, appCode: 'ALREADY_VERIFIED' });
    expect(await failureOf(client().auth.requestEmailVerification.mutate())).toMatchObject({
      httpStatus: 401,
    });
  });

  it('AC310-2: reset logs out old sessions, accepts only the new password, sets emailVerifiedAt; used token rejected', async () => {
    const identity = nextIdentity('reset');
    const registered = await register(identity);
    // Registration already used this email's 60 s slot.
    await clearEmailLimit(identity.email);
    await client().auth.requestPasswordReset.mutate({ email: identity.email });
    const token = tokenFromLink(
      mailsTo(identity.email).filter((m) => m.purpose === 'RESET_PASSWORD')[0]?.link ?? '',
    );
    await expect(
      client().auth.resetPassword.mutate({ token, newPassword: NEXT_PASSWORD }),
    ).resolves.toEqual({ ok: true });

    const old = await request(app.getHttpServer())
      .get('/trpc/auth.me')
      .set('Authorization', 'Bearer ' + registered.token);
    expect(old.status).toBe(401);

    await expect(
      client().auth.login.mutate({ identifier: identity.username, password: NEXT_PASSWORD }),
    ).resolves.toHaveProperty('token');
    expect(
      await failureOf(
        client().auth.login.mutate({ identifier: identity.username, password: PASSWORD }),
      ),
    ).toMatchObject({ httpStatus: 401 });

    const user = await prisma.user.findUnique({ where: { id: registered.user.id } });
    expect(user?.emailVerifiedAt).toBeInstanceOf(Date);

    expect(
      await failureOf(
        client().auth.resetPassword.mutate({ token, newPassword: 'another-password-x' }),
      ),
    ).toMatchObject({ appCode: 'EMAIL_TOKEN_INVALID' });
  });
});

describe('CH-310 limits, enumeration and redaction', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let accounts: EmailAccountService;
  let baseUrl = '';
  const logs: string[] = [];
  let unsubscribe: (() => void) | undefined;

  function client(options: { token?: string; ip?: string } = {}): Client {
    const headers: Record<string, string> = { 'x-forwarded-for': options.ip ?? nextIp() };
    if (options.token) headers.authorization = 'Bearer ' + options.token;
    return createTRPCClient<AppRouter>({ links: [httpLink({ url: baseUrl + '/trpc', headers })] });
  }

  function mailsTo(email: string) {
    return accounts.recordedMails().filter((mail) => mail.to === email);
  }

  async function clearEmailLimit(email: string) {
    const key = createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
    await redis.client.del('cardhub:mailrl:v1:email60:' + key, 'cardhub:mailrl:v1:email1h:' + key);
  }

  async function clearShortWindow(email: string) {
    const key = createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
    await redis.client.del('cardhub:mailrl:v1:email60:' + key);
  }

  async function rawReset(email: string, ip: string) {
    const started = performance.now();
    const response = await request(app.getHttpServer())
      .post('/trpc/auth.requestPasswordReset')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', ip)
      .send({ email });
    return { status: response.status, text: response.text, ms: performance.now() - started };
  }

  beforeAll(async () => {
    const { subscribeLogLines } = await import('../src/bootstrap/http-logger');
    unsubscribe = subscribeLogLines((line) => logs.push(line));
    // The CH-210 auth IP limiter allows 10 writes a minute; raise it so the
    // CH-310 per-IP mail limit (20 an hour) is the one under test.
    app = await createApp({
      rateLimitOverrides: { authMutation: { limit: 10_000, windowMs: 60_000 } },
    });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = 'http://127.0.0.1:' + String(address.port);
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    accounts = app.get(EmailAccountService);
  });

  afterAll(async () => {
    unsubscribe?.();
    await app?.close();
  });

  it('AC310-4: same email, 2nd within 60 s and 6th within an hour send nothing', async () => {
    const identity = nextIdentity('lim');
    await client().auth.register.mutate(identity);
    // Registration sent the 1st mail for this email.
    expect(mailsTo(identity.email)).toHaveLength(1);
    await expect(
      client().auth.requestPasswordReset.mutate({ email: identity.email }),
    ).resolves.toEqual({ ok: true });
    expect(mailsTo(identity.email)).toHaveLength(1);

    // Sends 2..5, each after the 60 s window.
    for (let n = 2; n <= 5; n += 1) {
      await clearShortWindow(identity.email);
      await client().auth.requestPasswordReset.mutate({ email: identity.email });
      expect(mailsTo(identity.email)).toHaveLength(n);
    }
    await clearShortWindow(identity.email);
    await expect(
      client().auth.requestPasswordReset.mutate({ email: identity.email }),
    ).resolves.toEqual({ ok: true });
    expect(mailsTo(identity.email)).toHaveLength(5);
  });

  it('AC310-4: same IP, 21st requestEmailVerification is TOO_MANY_REQUESTS; 21st requestPasswordReset equals a normal success and sends nothing', async () => {
    const ip = nextIp();
    const sessions: { token: string; email: string }[] = [];
    for (let n = 0; n < 21; n += 1) {
      const identity = nextIdentity('ipv' + String(n));
      const registered = await client().auth.register.mutate(identity);
      await clearEmailLimit(identity.email);
      sessions.push({ token: registered.token, email: identity.email });
    }
    for (let n = 0; n < 20; n += 1) {
      const s = sessions[n];
      if (!s) throw new Error('missing session');
      await expect(
        client({ token: s.token, ip }).auth.requestEmailVerification.mutate(),
      ).resolves.toEqual({ ok: true });
    }
    const last = sessions[20];
    if (!last) throw new Error('missing session');
    expect(
      await failureOf(client({ token: last.token, ip }).auth.requestEmailVerification.mutate()),
    ).toMatchObject({
      httpStatus: 429,
      appCode: 'TOO_MANY_REQUESTS',
    });

    const resetIp = nextIp();
    for (let n = 0; n < 20; n += 1) {
      const r = await rawReset(nextIdentity('ipr').email, resetIp);
      expect(r.status).toBe(200);
    }
    const known = nextIdentity('iprknown');
    await client().auth.register.mutate(known);
    await clearEmailLimit(known.email);
    const before = mailsTo(known.email).length;
    const normal = await rawReset(nextIdentity('normal').email, nextIp());
    const limited = await rawReset(known.email, resetIp);
    expect(limited.status).toBe(200);
    expect(limited.text).toBe(normal.text);
    expect(mailsTo(known.email)).toHaveLength(before);
  });

  it('AC310-3: existing, missing and banned emails get byte-identical bodies and similar timing', async () => {
    const existing = nextIdentity('exist');
    await client().auth.register.mutate(existing);
    const banned = nextIdentity('banned');
    const bannedUser = await client().auth.register.mutate(banned);
    await prisma.user.update({ where: { id: bannedUser.user.id }, data: { bannedAt: new Date() } });
    const missing = nextIdentity('missing');

    const bodies = new Set<string>();
    const samples: Record<string, number[]> = { existing: [], missing: [], banned: [] };
    const emails: Record<string, string> = {
      existing: existing.email,
      missing: missing.email,
      banned: banned.email,
    };
    for (let round = 0; round < 20; round += 1) {
      for (const kind of ['existing', 'missing', 'banned']) {
        const email = emails[kind] ?? '';
        await clearEmailLimit(email);
        const r = await rawReset(email, nextIp());
        expect(r.status).toBe(200);
        bodies.add(r.text);
        samples[kind]?.push(r.ms);
      }
    }
    expect(bodies.size).toBe(1);
    const median = (values: number[]) =>
      [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
    const medians = Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, median(v)]));
    const values = Object.values(medians);
    const spread = Math.max(...values) - Math.min(...values);
    process.stdout.write(
      'AC310-3 medians ms ' + JSON.stringify(medians) + ' spread ' + spread.toFixed(1) + '\n',
    );
    expect(spread).toBeLessThanOrEqual(50);
    // Banned account still received reset mails.
    expect(
      mailsTo(banned.email).filter((m) => m.purpose === 'RESET_PASSWORD').length,
    ).toBeGreaterThan(0);
  });

  it('error paths: oversize body is 413 and bad JSON is 400 on the new endpoints, without internal text', async () => {
    for (const path of [
      'auth.verifyEmail',
      'auth.resetPassword',
      'auth.requestPasswordReset',
      'auth.requestEmailVerification',
    ]) {
      const bad = await request(app.getHttpServer())
        .post('/trpc/' + path)
        .set('Content-Type', 'application/json')
        .set('X-Forwarded-For', nextIp())
        .send('{"token":"LEAK_MARKER"');
      expect(bad.status).toBe(400);
      expect(bad.text).not.toContain('LEAK_MARKER');
      expect(bad.text).not.toMatch(/SyntaxError|node_modules|at Object\./);

      const big = await request(app.getHttpServer())
        .post('/trpc/' + path)
        .set('Content-Type', 'application/json')
        .set('X-Forwarded-For', nextIp())
        .send('{"token":"' + 'x'.repeat(200 * 1024) + '"}');
      expect(big.status).toBe(413);
      expect(big.text).not.toMatch(/node_modules|at Object\./);
    }
  });

  it('AC310-6: application logs never contain a raw token, a new password or a full email', async () => {
    const identity = nextIdentity('leak');
    const registered = await client().auth.register.mutate(identity);
    await clearEmailLimit(identity.email);
    await client({ token: registered.token }).auth.requestEmailVerification.mutate();
    await clearEmailLimit(identity.email);
    await client().auth.requestPasswordReset.mutate({ email: identity.email });
    const secrets: string[] = [];
    for (const mail of mailsTo(identity.email)) secrets.push(tokenFromLink(mail.link));
    expect(secrets.length).toBeGreaterThanOrEqual(3);
    const reset = mailsTo(identity.email).filter((m) => m.purpose === 'RESET_PASSWORD')[0];
    await client().auth.resetPassword.mutate({
      token: tokenFromLink(reset?.link ?? ''),
      newPassword: NEXT_PASSWORD,
    });
    await client()
      .auth.verifyEmail.mutate({ token: 'bogus-token-value' })
      .catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const all = logs.join('\n');
    expect(all.length).toBeGreaterThan(0);
    for (const secret of [...secrets, NEXT_PASSWORD, identity.email]) {
      expect(all.split(secret).length - 1).toBe(0);
    }
  });
});

describe('CH-310 production with the log transport (AC310-5)', () => {
  let app: INestApplication;
  let baseUrl = '';

  beforeAll(async () => {
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = 'http://127.0.0.1:' + String(address.port);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('starts, and both request endpoints return 503 MAIL_NOT_CONFIGURED', async () => {
    const identity = nextIdentity('prod');
    const anon = createTRPCClient<AppRouter>({
      links: [httpLink({ url: baseUrl + '/trpc', headers: { 'x-forwarded-for': nextIp() } })],
    });
    const registered = await anon.auth.register.mutate(identity);
    const authed = createTRPCClient<AppRouter>({
      links: [
        httpLink({
          url: baseUrl + '/trpc',
          headers: { 'x-forwarded-for': nextIp(), authorization: 'Bearer ' + registered.token },
        }),
      ],
    });
    const health = await request(app.getHttpServer()).get('/health');
    expect(health.status).toBe(200);

    process.env.NODE_ENV = 'production';
    try {
      expect(
        await failureOf(anon.auth.requestPasswordReset.mutate({ email: identity.email })),
      ).toMatchObject({
        httpStatus: 503,
        appCode: 'MAIL_NOT_CONFIGURED',
      });
      expect(await failureOf(authed.auth.requestEmailVerification.mutate())).toMatchObject({
        httpStatus: 503,
        appCode: 'MAIL_NOT_CONFIGURED',
      });
      // verify/reset stay usable: an unknown token is still EMAIL_TOKEN_INVALID, not 503.
      expect(await failureOf(anon.auth.verifyEmail.mutate({ token: 'unknown' }))).toMatchObject({
        httpStatus: 400,
        appCode: 'EMAIL_TOKEN_INVALID',
      });
    } finally {
      process.env.NODE_ENV = 'test';
    }
  });
});

describe('CH-310 Sentry envelopes (AC310-6)', () => {
  const sent: string[] = [];
  let app: INestApplication;
  let accounts: EmailAccountService;
  let prisma: PrismaService;

  beforeAll(async () => {
    const Sentry = await import('@sentry/node');
    const { sentryInitOptions } = await import('../src/common/sentry-options');
    Sentry.init({
      ...sentryInitOptions(
        { SENTRY_DSN: 'https://public@o0.ingest.sentry.io/0', NODE_ENV: 'test' },
        (options) =>
          Sentry.createTransport(options, async (req) => {
            sent.push(typeof req.body === 'string' ? req.body : new TextDecoder().decode(req.body));
            return { statusCode: 200 };
          }),
      ),
      tracesSampleRate: 1,
    });
    app = await createApp();
    await app.init();
    accounts = app.get(EmailAccountService);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
    const Sentry = await import('@sentry/node');
    await Sentry.close(2_000);
  });

  it('carries no raw token or new password after verify and reset calls', async () => {
    const Sentry = await import('@sentry/node');
    const identity = nextIdentity('sentry');
    const registered = await request(app.getHttpServer())
      .post('/trpc/auth.register')
      .set('Content-Type', 'application/json')
      .send(identity);
    expect(registered.status).toBe(200);
    const userId: string = registered.body.result.data.user.id;
    const redis = app.get(RedisService);
    const key = createHash('sha256').update(identity.email.toLowerCase(), 'utf8').digest('hex');
    await redis.client.del('cardhub:mailrl:v1:email60:' + key, 'cardhub:mailrl:v1:email1h:' + key);
    await request(app.getHttpServer())
      .post('/trpc/auth.requestPasswordReset')
      .set('Content-Type', 'application/json')
      .send({ email: identity.email });
    const mail = accounts
      .recordedMails()
      .filter((m) => m.to === identity.email && m.purpose === 'RESET_PASSWORD')[0];
    const token = tokenFromLink(mail?.link ?? '');

    sent.length = 0;
    const reset = await request(app.getHttpServer())
      .post('/trpc/auth.resetPassword?token=' + encodeURIComponent(token))
      .set('Content-Type', 'application/json')
      .send({ token, newPassword: NEXT_PASSWORD });
    expect(reset.status).toBe(200);
    const verify = await request(app.getHttpServer())
      .post('/trpc/auth.verifyEmail')
      .set('Content-Type', 'application/json')
      .send({ token });
    expect(verify.status).toBe(400);
    // Force error and message events that quote the inputs, as an SDK or a log line could.
    Sentry.captureException(
      new Error('probe body ' + JSON.stringify({ token, newPassword: NEXT_PASSWORD })),
    );
    Sentry.captureMessage(
      'probe nested ' +
        JSON.stringify({ data: JSON.stringify({ token, newPassword: NEXT_PASSWORD }) }),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    await Sentry.flush(2_000);
    const envelope = sent.join('\n');
    expect(envelope).toContain('probe');
    process.stdout.write(
      'AC310-6 sentry envelope bytes ' +
        String(envelope.length) +
        ' token hits ' +
        String(envelope.split(token).length - 1) +
        ' password hits ' +
        String(envelope.split(NEXT_PASSWORD).length - 1) +
        '\n',
    );
    expect(envelope).not.toContain(token);
    expect(envelope).not.toContain(NEXT_PASSWORD);
  });
});

describe('CH-310 review follow-ups', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let accounts: EmailAccountService;
  let baseUrl = '';

  function client(options: { token?: string } = {}): Client {
    const headers: Record<string, string> = { 'x-forwarded-for': nextIp() };
    if (options.token) headers.authorization = 'Bearer ' + options.token;
    return createTRPCClient<AppRouter>({ links: [httpLink({ url: baseUrl + '/trpc', headers })] });
  }

  function mailsTo(email: string, purpose?: 'VERIFY_EMAIL' | 'RESET_PASSWORD') {
    return accounts
      .recordedMails()
      .filter((mail) => mail.to === email && (purpose === undefined || mail.purpose === purpose));
  }

  async function clearEmailLimit(email: string) {
    const key = createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
    await redis.client.del('cardhub:mailrl:v1:email60:' + key, 'cardhub:mailrl:v1:email1h:' + key);
  }

  beforeAll(async () => {
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = 'http://127.0.0.1:' + String(address.port);
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    accounts = app.get(EmailAccountService);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('changePassword invalidates outstanding reset tokens', async () => {
    const identity = nextIdentity('chpw');
    const registered = await client().auth.register.mutate(identity);
    await clearEmailLimit(identity.email);
    await client().auth.requestPasswordReset.mutate({ email: identity.email });
    const resetToken = tokenFromLink(mailsTo(identity.email, 'RESET_PASSWORD')[0]?.link ?? '');

    const changed = await client({ token: registered.token }).auth.changePassword.mutate({
      currentPassword: PASSWORD,
      newPassword: 'changed-horse-310',
    });
    expect(typeof changed.token).toBe('string');

    expect(
      await failureOf(
        client().auth.resetPassword.mutate({ token: resetToken, newPassword: NEXT_PASSWORD }),
      ),
    ).toMatchObject({ httpStatus: 400, appCode: 'EMAIL_TOKEN_INVALID' });
    await expect(
      client().auth.login.mutate({ identifier: identity.username, password: 'changed-horse-310' }),
    ).resolves.toHaveProperty('token');
    expect(
      await failureOf(
        client().auth.login.mutate({ identifier: identity.username, password: NEXT_PASSWORD }),
      ),
    ).toMatchObject({ httpStatus: 401 });
  });

  it('a verification token cannot reset the password, and a reset token cannot verify the email', async () => {
    const identity = nextIdentity('cross');
    const registered = await client().auth.register.mutate(identity);
    const verifyToken = tokenFromLink(mailsTo(identity.email, 'VERIFY_EMAIL')[0]?.link ?? '');
    await clearEmailLimit(identity.email);
    await client().auth.requestPasswordReset.mutate({ email: identity.email });
    const resetToken = tokenFromLink(mailsTo(identity.email, 'RESET_PASSWORD')[0]?.link ?? '');

    expect(
      await failureOf(
        client().auth.resetPassword.mutate({ token: verifyToken, newPassword: NEXT_PASSWORD }),
      ),
    ).toMatchObject({ httpStatus: 400, appCode: 'EMAIL_TOKEN_INVALID' });
    expect(await failureOf(client().auth.verifyEmail.mutate({ token: resetToken }))).toMatchObject({
      httpStatus: 400,
      appCode: 'EMAIL_TOKEN_INVALID',
    });
    // Neither token was consumed by the cross-purpose attempt.
    await expect(client().auth.verifyEmail.mutate({ token: verifyToken })).resolves.toEqual({
      ok: true,
    });
    await expect(
      client().auth.resetPassword.mutate({ token: resetToken, newPassword: NEXT_PASSWORD }),
    ).resolves.toEqual({ ok: true });
    expect(registered.user.id).toBeTruthy();
  });

  it('explicit requestEmailVerification reports a delivery failure, keeps the old token and refunds the 60 s slot', async () => {
    const { LogMailTransport } = await import('../src/modules/auth/mail-transport');
    const identity = nextIdentity('sendfail');
    const registered = await client().auth.register.mutate(identity);
    const oldToken = tokenFromLink(mailsTo(identity.email, 'VERIFY_EMAIL')[0]?.link ?? '');
    await clearEmailLimit(identity.email);

    const spy = jest
      .spyOn(LogMailTransport.prototype, 'send')
      .mockRejectedValueOnce(new Error('smtp down'));
    try {
      const failure = await failureOf(
        client({ token: registered.token }).auth.requestEmailVerification.mutate(),
      );
      expect(failure).toMatchObject({ httpStatus: 503, appCode: 'MAIL_SEND_FAILED' });
    } finally {
      spy.mockRestore();
    }

    // Old token still works.
    await expect(client().auth.verifyEmail.mutate({ token: oldToken })).resolves.toEqual({
      ok: true,
    });
  });

  it('after a failed explicit send the user can retry immediately', async () => {
    const { LogMailTransport } = await import('../src/modules/auth/mail-transport');
    const identity = nextIdentity('retry');
    const registered = await client().auth.register.mutate(identity);
    await clearEmailLimit(identity.email);

    const spy = jest
      .spyOn(LogMailTransport.prototype, 'send')
      .mockRejectedValueOnce(new Error('smtp down'));
    try {
      await failureOf(client({ token: registered.token }).auth.requestEmailVerification.mutate());
    } finally {
      spy.mockRestore();
    }
    const before = mailsTo(identity.email, 'VERIFY_EMAIL').length;
    await expect(
      client({ token: registered.token }).auth.requestEmailVerification.mutate(),
    ).resolves.toEqual({ ok: true });
    expect(mailsTo(identity.email, 'VERIFY_EMAIL')).toHaveLength(before + 1);
  });

  it('registration still succeeds when the automatic verification mail fails', async () => {
    const { LogMailTransport } = await import('../src/modules/auth/mail-transport');
    const identity = nextIdentity('regfail');
    const spy = jest
      .spyOn(LogMailTransport.prototype, 'send')
      .mockRejectedValueOnce(new Error('smtp down'));
    try {
      await expect(client().auth.register.mutate(identity)).resolves.toHaveProperty('token');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('CH-310 AC310-9: older tokens are retired only after the mail is sent', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let accounts: EmailAccountService;
  let baseUrl = '';

  function client(options: { token?: string } = {}): Client {
    const headers: Record<string, string> = { 'x-forwarded-for': nextIp() };
    if (options.token) headers.authorization = 'Bearer ' + options.token;
    return createTRPCClient<AppRouter>({ links: [httpLink({ url: baseUrl + '/trpc', headers })] });
  }

  function mailsTo(email: string, purpose: 'VERIFY_EMAIL' | 'RESET_PASSWORD') {
    return accounts.recordedMails().filter((mail) => mail.to === email && mail.purpose === purpose);
  }

  async function clearEmailLimit(email: string) {
    const key = createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
    await redis.client.del('cardhub:mailrl:v1:email60:' + key, 'cardhub:mailrl:v1:email1h:' + key);
  }

  /** Waits until the token with this plaintext is retired or has retired older ones. */
  async function waitForHashSettled(userId: string, plain: string) {
    const deadline = Date.now() + 5000;
    const hash = hashEmailToken(plain);
    while (Date.now() < deadline) {
      const rows = await tokens(userId, 'RESET_PASSWORD');
      const mine = rows.find((row) => row.tokenHash === hash);
      if (
        mine &&
        (mine.usedAt !== null ||
          rows.some(
            (row) =>
              row.tokenHash !== hash && row.createdAt <= mine.createdAt && row.usedAt !== null,
          ))
      ) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('token bookkeeping did not settle');
  }

  async function tokens(userId: string, purpose: 'VERIFY_EMAIL' | 'RESET_PASSWORD') {
    return prisma.emailToken.findMany({
      where: { userId, purpose },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Reset delivery is asynchronous; wait until the newest token has been settled. */
  async function waitForSettled(
    userId: string,
    purpose: 'VERIFY_EMAIL' | 'RESET_PASSWORD',
    count: number,
  ) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const rows = await tokens(userId, purpose);
      const newest = rows[rows.length - 1];
      const older = rows.slice(0, -1);
      if (
        rows.length === count &&
        newest &&
        (newest.usedAt !== null || older.every((row) => row.usedAt !== null))
      ) {
        // Give the bookkeeping one more tick so a wrong retire would show up.
        await new Promise((resolve) => setTimeout(resolve, 50));
        return tokens(userId, purpose);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('token bookkeeping did not settle');
  }

  async function withFailingMail<T>(run: () => Promise<T>): Promise<T> {
    const { LogMailTransport } = await import('../src/modules/auth/mail-transport');
    const spy = jest
      .spyOn(LogMailTransport.prototype, 'send')
      .mockRejectedValueOnce(new Error('smtp down'));
    try {
      return await run();
    } finally {
      spy.mockRestore();
    }
  }

  beforeAll(async () => {
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = 'http://127.0.0.1:' + String(address.port);
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    accounts = app.get(EmailAccountService);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('AC310-9 reset: a failed second send keeps A usable and retires only the new token', async () => {
    const identity = nextIdentity('ac9rf');
    const registered = await client().auth.register.mutate(identity);
    await clearEmailLimit(identity.email);
    await client().auth.requestPasswordReset.mutate({ email: identity.email });
    await waitForSettled(registered.user.id, 'RESET_PASSWORD', 1);
    const tokenA = tokenFromLink(mailsTo(identity.email, 'RESET_PASSWORD')[0]?.link ?? '');

    await clearEmailLimit(identity.email);
    await withFailingMail(() =>
      client().auth.requestPasswordReset.mutate({ email: identity.email }),
    );
    const rows = await waitForSettled(registered.user.id, 'RESET_PASSWORD', 2);
    expect(rows[0]?.tokenHash).toBe(hashEmailToken(tokenA));
    expect(rows[0]?.usedAt).toBeNull();
    expect(rows[1]?.usedAt).not.toBeNull();
    expect(mailsTo(identity.email, 'RESET_PASSWORD')).toHaveLength(1);

    await expect(
      client().auth.resetPassword.mutate({ token: tokenA, newPassword: NEXT_PASSWORD }),
    ).resolves.toEqual({ ok: true });
  });

  it('AC310-9 reset: a successful second send retires A and the new token works', async () => {
    const identity = nextIdentity('ac9rs');
    const registered = await client().auth.register.mutate(identity);
    await clearEmailLimit(identity.email);
    await client().auth.requestPasswordReset.mutate({ email: identity.email });
    await waitForSettled(registered.user.id, 'RESET_PASSWORD', 1);
    const tokenA = tokenFromLink(mailsTo(identity.email, 'RESET_PASSWORD')[0]?.link ?? '');

    await clearEmailLimit(identity.email);
    await client().auth.requestPasswordReset.mutate({ email: identity.email });
    const rows = await waitForSettled(registered.user.id, 'RESET_PASSWORD', 2);
    const tokenB = tokenFromLink(mailsTo(identity.email, 'RESET_PASSWORD')[1]?.link ?? '');
    expect(rows[0]?.usedAt).not.toBeNull();
    expect(rows[1]?.usedAt).toBeNull();

    expect(
      await failureOf(
        client().auth.resetPassword.mutate({ token: tokenA, newPassword: NEXT_PASSWORD }),
      ),
    ).toMatchObject({ httpStatus: 400, appCode: 'EMAIL_TOKEN_INVALID' });
    await expect(
      client().auth.resetPassword.mutate({ token: tokenB, newPassword: NEXT_PASSWORD }),
    ).resolves.toEqual({ ok: true });
  });

  it('AC310-9 verify: a failed explicit send keeps the registration token usable and retires the new token', async () => {
    const identity = nextIdentity('ac9vf');
    const registered = await client().auth.register.mutate(identity);
    const tokenA = tokenFromLink(mailsTo(identity.email, 'VERIFY_EMAIL')[0]?.link ?? '');
    await clearEmailLimit(identity.email);

    const failure = await withFailingMail(() =>
      failureOf(client({ token: registered.token }).auth.requestEmailVerification.mutate()),
    );
    expect(failure).toMatchObject({ httpStatus: 503, appCode: 'MAIL_SEND_FAILED' });

    // The token of the failed send is retired (周扒皮 non-blocking item).
    const rows = await tokens(registered.user.id, 'VERIFY_EMAIL');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.tokenHash).toBe(hashEmailToken(tokenA));
    expect(rows[0]?.usedAt).toBeNull();
    expect(rows[1]?.usedAt).not.toBeNull();

    await expect(client().auth.verifyEmail.mutate({ token: tokenA })).resolves.toEqual({
      ok: true,
    });
  });

  it('AC310-9 verify: a successful explicit send retires the registration token', async () => {
    const identity = nextIdentity('ac9vs');
    const registered = await client().auth.register.mutate(identity);
    const tokenA = tokenFromLink(mailsTo(identity.email, 'VERIFY_EMAIL')[0]?.link ?? '');
    await clearEmailLimit(identity.email);
    await expect(
      client({ token: registered.token }).auth.requestEmailVerification.mutate(),
    ).resolves.toEqual({ ok: true });
    const tokenB = tokenFromLink(mailsTo(identity.email, 'VERIFY_EMAIL')[1]?.link ?? '');

    expect(await failureOf(client().auth.verifyEmail.mutate({ token: tokenA }))).toMatchObject({
      httpStatus: 400,
      appCode: 'EMAIL_TOKEN_INVALID',
    });
    await expect(client().auth.verifyEmail.mutate({ token: tokenB })).resolves.toEqual({
      ok: true,
    });
  });

  it('review #3: a slower earlier reset send that succeeds does not retire the newer delivered token (createdAt order)', async () => {
    const { LogMailTransport } = await import('../src/modules/auth/mail-transport');
    const identity = nextIdentity('ac9slow');
    const registered = await client().auth.register.mutate(identity);
    const uid = registered.user.id;
    await clearEmailLimit(identity.email);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = jest.spyOn(LogMailTransport.prototype, 'send').mockImplementationOnce(() => gate);
    try {
      await accounts.requestPasswordReset({
        email: identity.email,
        ip: nextIp(),
        acceptLanguage: undefined,
        deps: { newToken: () => 'slow-earlier-reset-token-' + identity.email },
      });
      // Make sure the newer token is strictly later.
      await new Promise((resolve) => setTimeout(resolve, 20));
      await clearEmailLimit(identity.email);
      await accounts.requestPasswordReset({
        email: identity.email,
        ip: nextIp(),
        acceptLanguage: undefined,
        deps: { newToken: () => 'newer-reset-token-' + identity.email },
      });
      await waitForHashSettled(uid, 'newer-reset-token-' + identity.email);
      release();
      await waitForHashSettled(uid, 'slow-earlier-reset-token-' + identity.email);
    } finally {
      spy.mockRestore();
    }
    const rows = await tokens(uid, 'RESET_PASSWORD');
    const newer = rows.find(
      (row) => row.tokenHash === hashEmailToken('newer-reset-token-' + identity.email),
    );
    expect(newer?.usedAt).toBeNull();
    await expect(
      client().auth.resetPassword.mutate({
        token: 'newer-reset-token-' + identity.email,
        newPassword: NEXT_PASSWORD,
      }),
    ).resolves.toEqual({ ok: true });
  });

  it('round 2 #2: in the same millisecond, an earlier reset send that succeeds later never invalidates the newer token (40 rounds)', async () => {
    const { LogMailTransport } = await import('../src/modules/auth/mail-transport');
    const failures: number[] = [];
    for (let round = 0; round < 40; round += 1) {
      const identity = nextIdentity('tie' + String(round));
      const registered = await client().auth.register.mutate(identity);
      const uid = registered.user.id;
      await clearEmailLimit(identity.email);
      const earlier = 'tie-earlier-' + identity.email;
      const newer = 'tie-newer-' + identity.email;
      let releaseFirst: () => void = () => undefined;
      let releaseSecond: () => void = () => undefined;
      const first = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const second = new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      const spy = jest
        .spyOn(LogMailTransport.prototype, 'send')
        .mockImplementationOnce(() => first)
        .mockImplementationOnce(() => second);
      try {
        await accounts.requestPasswordReset({
          email: identity.email,
          ip: nextIp(),
          acceptLanguage: undefined,
          deps: { newToken: () => earlier },
        });
        await clearEmailLimit(identity.email);
        await accounts.requestPasswordReset({
          email: identity.email,
          ip: nextIp(),
          acceptLanguage: undefined,
          deps: { newToken: () => newer },
        });
        // Force the createdAt tie the millisecond clock allows.
        await prisma.emailToken.updateMany({
          where: {
            userId: uid,
            tokenHash: { in: [hashEmailToken(earlier), hashEmailToken(newer)] },
          },
          data: { createdAt: new Date() },
        });
        // The later request finishes first, then the earlier one.
        releaseSecond();
        await new Promise((resolve) => setTimeout(resolve, 150));
        releaseFirst();
        await new Promise((resolve) => setTimeout(resolve, 150));
      } finally {
        spy.mockRestore();
      }
      const rows = await tokens(uid, 'RESET_PASSWORD');
      const newerRow = rows.find((row) => row.tokenHash === hashEmailToken(newer));
      const earlierRow = rows.find((row) => row.tokenHash === hashEmailToken(earlier));
      if (!newerRow || newerRow.usedAt !== null || !earlierRow || earlierRow.usedAt === null) {
        failures.push(round);
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);

  function failBookkeepingWrites(times: number) {
    const original = prisma.emailToken.updateMany.bind(prisma.emailToken);
    let left = times;
    return jest.spyOn(prisma.emailToken, 'updateMany').mockImplementation(((
      args: Parameters<typeof original>[0],
    ) => {
      // Bookkeeping retires tokens by setting usedAt; fail only those writes.
      if (left > 0 && args?.data && 'usedAt' in args.data && args.data.usedAt !== null) {
        left -= 1;
        return Promise.reject(new Error('db write failed'));
      }
      return original(args);
    }) as typeof original);
  }

  it('round 2 #3: bookkeeping retry succeeds after the first write fails', async () => {
    const identity = nextIdentity('retry1');
    const registered = await client().auth.register.mutate(identity);
    const oldToken = tokenFromLink(mailsTo(identity.email, 'VERIFY_EMAIL')[0]?.link ?? '');
    await clearEmailLimit(identity.email);
    const spy = failBookkeepingWrites(1);
    try {
      await expect(
        client({ token: registered.token }).auth.requestEmailVerification.mutate(),
      ).resolves.toEqual({ ok: true });
    } finally {
      spy.mockRestore();
    }
    const rows = await tokens(registered.user.id, 'VERIFY_EMAIL');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.tokenHash).toBe(hashEmailToken(oldToken));
    expect(rows[0]?.usedAt).not.toBeNull();
    expect(rows[1]?.usedAt).toBeNull();
  });

  it('round 2 #3: when both bookkeeping writes fail the error reaches the caller', async () => {
    const identity = nextIdentity('retry2');
    const registered = await client().auth.register.mutate(identity);
    await clearEmailLimit(identity.email);
    const spy = failBookkeepingWrites(2);
    let failure: { httpStatus: unknown; appCode: unknown; code: unknown };
    try {
      failure = await failureOf(
        client({ token: registered.token }).auth.requestEmailVerification.mutate(),
      );
    } finally {
      spy.mockRestore();
    }
    expect(failure.httpStatus).toBe(500);
  });

  it('review #3: registration auto-send retires the new token when it fails and older ones when it succeeds', async () => {
    const { LogMailTransport } = await import('../src/modules/auth/mail-transport');
    const identity = nextIdentity('ac9reg');
    const spy = jest
      .spyOn(LogMailTransport.prototype, 'send')
      .mockRejectedValueOnce(new Error('smtp down'));
    let registered;
    try {
      registered = await client().auth.register.mutate(identity);
    } finally {
      spy.mockRestore();
    }
    const afterFailure = await tokens(registered.user.id, 'VERIFY_EMAIL');
    expect(afterFailure).toHaveLength(1);
    expect(afterFailure[0]?.usedAt).not.toBeNull();

    // Existing older token from the failed send stays retired; a new delivered one is live.
    await clearEmailLimit(identity.email);
    await accounts.sendVerificationAfterRegister({
      userId: registered.user.id,
      email: identity.email,
      acceptLanguage: undefined,
    });
    const afterSuccess = await tokens(registered.user.id, 'VERIFY_EMAIL');
    expect(afterSuccess).toHaveLength(2);
    expect(afterSuccess[1]?.usedAt).toBeNull();
    const delivered = tokenFromLink(mailsTo(identity.email, 'VERIFY_EMAIL')[0]?.link ?? '');
    expect(afterSuccess[1]?.tokenHash).toBe(hashEmailToken(delivered));
  });
});

describe('CH-310 MAIL_SEND_FAILED (real tRPC client over HTTP)', () => {
  let app: INestApplication;
  let redis: RedisService;
  let baseUrl = '';

  beforeAll(async () => {
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = 'http://127.0.0.1:' + String(address.port);
    redis = app.get(RedisService);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('an explicit verification request whose mail fails returns 503 MAIL_SEND_FAILED without internal text', async () => {
    const { LogMailTransport } = await import('../src/modules/auth/mail-transport');
    const identity = nextIdentity('sendfailed');
    const headers = { 'x-forwarded-for': nextIp() };
    const anon = createTRPCClient<AppRouter>({
      links: [httpLink({ url: baseUrl + '/trpc', headers })],
    });
    const registered = await anon.auth.register.mutate(identity);
    const key = createHash('sha256').update(identity.email.toLowerCase(), 'utf8').digest('hex');
    await redis.client.del('cardhub:mailrl:v1:email60:' + key, 'cardhub:mailrl:v1:email1h:' + key);
    const authed = createTRPCClient<AppRouter>({
      links: [
        httpLink({
          url: baseUrl + '/trpc',
          headers: { ...headers, authorization: 'Bearer ' + registered.token },
        }),
      ],
    });

    const spy = jest
      .spyOn(LogMailTransport.prototype, 'send')
      .mockRejectedValueOnce(new Error('SMTP_INTERNAL_MARKER connection refused'));
    let caught: unknown;
    try {
      await authed.auth.requestEmailVerification.mutate();
    } catch (error) {
      caught = error;
    } finally {
      spy.mockRestore();
    }
    expect(caught).toBeInstanceOf(TRPCClientError);
    expect(errorInfo(caught)).toMatchObject({ httpStatus: 503, appCode: 'MAIL_SEND_FAILED' });
    // Check the bytes the server sent, not the client-side error object (which
    // carries a stack only outside production).
    const spy2 = jest
      .spyOn(LogMailTransport.prototype, 'send')
      .mockRejectedValueOnce(new Error('SMTP_INTERNAL_MARKER connection refused'));
    let rawFailed;
    try {
      rawFailed = await request(app.getHttpServer())
        .post('/trpc/auth.requestEmailVerification')
        .set('Authorization', 'Bearer ' + registered.token)
        .set('X-Forwarded-For', nextIp())
        .set('Content-Type', 'application/json')
        .send({});
    } finally {
      spy2.mockRestore();
    }
    expect(rawFailed.status).toBe(503);
    const text = rawFailed.text;
    expect(text).toContain('MAIL_SEND_FAILED');
    expect(text).not.toContain('MAIL_NOT_CONFIGURED');
    // Outside production tRPC adds a stack of its own frames; the transport error never appears.
    for (const leak of ['SMTP_INTERNAL_MARKER', 'connection refused', 'smtp down', 'prisma']) {
      expect(text).not.toContain(leak);
    }
  });
});
