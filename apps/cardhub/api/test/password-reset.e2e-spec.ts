import type { INestApplication } from '@nestjs/common';
import { APP_ERROR_CODES } from '@repo/shared';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import { AuthService } from '../src/modules/auth/auth.service';
import { createHash } from 'node:crypto';
import { EmailAccountService } from '../src/modules/auth/email-account.service';
import { hashEmailToken } from '../src/modules/auth/email-token';
import { RedisService } from '../src/modules/redis/redis.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';

const PASSWORD = 'correct-horse';
let redis: RedisService;
let accounts: EmailAccountService;

function resetMails() {
  return accounts
    .recordedMails()
    .filter((mail) => mail.purpose === 'RESET_PASSWORD')
    .map((mail) => ({ to: mail.to, token: new URL(mail.link).searchParams.get('token') ?? '' }));
}

/** Registration sends a verification mail that uses the email's 60 s slot. */
async function clearEmailLimit(email: string) {
  const key = createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
  await redis.client.del('cardhub:mailrl:v1:email60:' + key, 'cardhub:mailrl:v1:email1h:' + key);
}
const NEXT_PASSWORD = 'correct-horse-2';

let sequence = 0;

function nextIdentity(label: string) {
  sequence += 1;
  const suffix = `${Date.now().toString(36)}${sequence.toString(36)}`;
  return {
    email: `${label}-${suffix}@cardhub.test`,
    username: `r${suffix}`.slice(0, 24),
    password: PASSWORD,
    ip: `203.0.113.${(sequence % 200) + 1}`,
  };
}

function expectString(value: unknown): string {
  expect(typeof value).toBe('string');
  if (typeof value !== 'string') {
    throw new Error('expected a string');
  }
  return value;
}

function resultData(body: { result?: { data?: unknown } }): Record<string, unknown> {
  const data = body.result?.data;
  expect(data).toEqual(expect.any(Object));
  if (typeof data !== 'object' || data === null) {
    throw new Error('expected a result object');
  }
  return data;
}

function appCode(body: { error?: { data?: { appCode?: unknown } } }): unknown {
  return body.error?.data?.appCode;
}

async function register(app: INestApplication, identity: ReturnType<typeof nextIdentity>) {
  const response = await request(app.getHttpServer())
    .post('/trpc/auth.register')
    .set('Content-Type', 'application/json')
    .set('X-Forwarded-For', identity.ip)
    .send({
      email: identity.email,
      username: identity.username,
      password: identity.password,
    });
  expect(response.status).toBe(200);
  const data = resultData(response.body);
  const user = data.user;
  expect(user).toEqual(expect.any(Object));
  if (typeof user !== 'object' || user === null || !('id' in user)) {
    throw new Error('expected a user');
  }
  return { token: expectString(data.token), id: expectString(user.id) };
}

describe('password reset API', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createApp();
    await app.init();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    accounts = app.get(EmailAccountService);
  });

  afterEach(() => {
    accounts.clearRecordedMails();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('fails with 503 MAIL_NOT_CONFIGURED and writes no token in production with the log transport (46-1)', async () => {
    const identity = nextIdentity('nomail');
    const registered = await register(app, identity);
    const before = await prisma.emailToken.count({
      where: { userId: registered.id, purpose: 'RESET_PASSWORD' },
    });

    process.env.NODE_ENV = 'production';
    let response;
    try {
      response = await request(app.getHttpServer())
        .post('/trpc/auth.requestPasswordReset')
        .set('Content-Type', 'application/json')
        .set('X-Forwarded-For', identity.ip)
        .send({ email: identity.email });
    } finally {
      process.env.NODE_ENV = 'test';
    }

    expect(response.status).toBe(503);
    expect(appCode(response.body)).toBe(APP_ERROR_CODES.MAIL_NOT_CONFIGURED);
    const after = await prisma.emailToken.count({
      where: { userId: registered.id, purpose: 'RESET_PASSWORD' },
    });
    expect(after).toBe(before);
  });

  it('returns ok and writes no row for an unknown email when mail is configured (46-2)', async () => {
    const email = nextIdentity('missing').email;

    const response = await request(app.getHttpServer())
      .post('/trpc/auth.requestPasswordReset')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', '203.0.113.250')
      .send({ email });

    expect(response.status).toBe(200);
    expect(resultData(response.body)).toEqual({ ok: true });
    expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    expect(resetMails()).toHaveLength(0);
  });

  it('stores a hash with a 15-minute expiry and never the plaintext token (46-3)', async () => {
    const identity = nextIdentity('hash');
    const registered = await register(app, identity);
    await clearEmailLimit(identity.email);
    const started = Date.now();

    const response = await request(app.getHttpServer())
      .post('/trpc/auth.requestPasswordReset')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ email: identity.email.toUpperCase() });

    expect(response.status).toBe(200);
    expect(resultData(response.body)).toEqual({ ok: true });
    const mails = resetMails();
    expect(mails).toHaveLength(1);
    const plaintext = mails[0]?.token;
    expect(typeof plaintext).toBe('string');
    if (typeof plaintext !== 'string') throw new Error('expected a token');
    expect(mails[0]?.to).toBe(identity.email);

    const rows = await prisma.emailToken.findMany({
      where: { userId: registered.id, purpose: 'RESET_PASSWORD' },
    });
    expect(rows).toHaveLength(1);
    const row = rows[0];
    if (!row) throw new Error('expected a token row');
    expect(row.usedAt).toBeNull();
    expect(row.tokenHash).toBe(hashEmailToken(plaintext));
    expect(row.tokenHash).not.toBe(plaintext);
    expect(
      JSON.stringify(row, (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
      ),
    ).not.toContain(plaintext);
    const ttl = row.expiresAt.getTime() - started;
    expect(ttl).toBeGreaterThanOrEqual(14 * 60_000);
    expect(ttl).toBeLessThanOrEqual(16 * 60_000);
  });

  it('resets the password, revokes old JWTs, and rejects a reused token (46-4)', async () => {
    const identity = nextIdentity('reset');
    const registered = await register(app, identity);
    await clearEmailLimit(identity.email);
    const auth = app.get(AuthService);
    expect(auth.verify(registered.token).ver).toBe(0);

    const requested = await request(app.getHttpServer())
      .post('/trpc/auth.requestPasswordReset')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ email: identity.email });
    expect(requested.status).toBe(200);
    const plaintext = resetMails()[0]?.token;
    expect(typeof plaintext).toBe('string');
    if (typeof plaintext !== 'string') throw new Error('expected a token');

    const reset = await request(app.getHttpServer())
      .post('/trpc/auth.resetPassword')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ token: plaintext, newPassword: NEXT_PASSWORD });
    expect(reset.status).toBe(200);
    expect(resultData(reset.body)).toEqual({ ok: true });
    expect(reset.body.result.data).not.toHaveProperty('token');

    const oldSession = await request(app.getHttpServer())
      .get('/trpc/users.me')
      .set('Authorization', `Bearer ${registered.token}`);
    expect(oldSession.status).toBe(401);
    expect(appCode(oldSession.body)).toBe(APP_ERROR_CODES.UNAUTHORIZED);

    const login = await request(app.getHttpServer())
      .post('/trpc/auth.login')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ identifier: identity.username, password: NEXT_PASSWORD });
    expect(login.status).toBe(200);
    const nextToken = expectString(resultData(login.body).token);
    expect(auth.verify(nextToken).ver).toBe(1);

    const oldPassword = await request(app.getHttpServer())
      .post('/trpc/auth.login')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ identifier: identity.username, password: PASSWORD });
    expect(oldPassword.status).toBe(401);

    const row = await prisma.emailToken.findFirst({
      where: { userId: registered.id, purpose: 'RESET_PASSWORD' },
    });
    expect(row?.usedAt).toEqual(expect.any(Date));

    const reused = await request(app.getHttpServer())
      .post('/trpc/auth.resetPassword')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ token: plaintext, newPassword: 'another-password' });
    expect(reused.status).toBe(400);
    expect(appCode(reused.body)).toBe(APP_ERROR_CODES.EMAIL_TOKEN_INVALID);
  });

  it('lets only one concurrent reset succeed for the same token', async () => {
    const identity = nextIdentity('race');
    const registered = await register(app, identity);
    await clearEmailLimit(identity.email);
    const requested = await request(app.getHttpServer())
      .post('/trpc/auth.requestPasswordReset')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ email: identity.email });
    expect(requested.status).toBe(200);
    const plaintext = resetMails()[0]?.token;
    expect(typeof plaintext).toBe('string');
    if (typeof plaintext !== 'string') throw new Error('expected a token');

    const passwordA = 'correct-horse-a';
    const passwordB = 'correct-horse-b';
    const attempts = await Promise.all([
      request(app.getHttpServer())
        .post('/trpc/auth.resetPassword')
        .set('Content-Type', 'application/json')
        .set('X-Forwarded-For', identity.ip)
        .send({ token: plaintext, newPassword: passwordA }),
      request(app.getHttpServer())
        .post('/trpc/auth.resetPassword')
        .set('Content-Type', 'application/json')
        .set('X-Forwarded-For', identity.ip)
        .send({ token: plaintext, newPassword: passwordB }),
    ]);
    const succeeded = attempts.filter((response) => response.status === 200);
    const rejected = attempts.filter((response) => response.status === 400);
    expect(succeeded).toHaveLength(1);
    expect(resultData(succeeded[0].body)).toEqual({ ok: true });
    expect(rejected).toHaveLength(1);
    expect(appCode(rejected[0].body)).toBe(APP_ERROR_CODES.EMAIL_TOKEN_INVALID);

    const winner = attempts[0].status === 200 ? passwordA : passwordB;
    const loser = attempts[0].status === 200 ? passwordB : passwordA;
    const won = await request(app.getHttpServer())
      .post('/trpc/auth.login')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ identifier: identity.username, password: winner });
    const lost = await request(app.getHttpServer())
      .post('/trpc/auth.login')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ identifier: identity.username, password: loser });
    const oldPassword = await request(app.getHttpServer())
      .post('/trpc/auth.login')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', identity.ip)
      .send({ identifier: identity.username, password: identity.password });
    expect(won.status).toBe(200);
    expect(lost.status).toBe(401);
    expect(oldPassword.status).toBe(401);

    const row = await prisma.emailToken.findFirst({
      where: { userId: registered.id, purpose: 'RESET_PASSWORD' },
    });
    expect(row?.usedAt).toEqual(expect.any(Date));
  });
});
