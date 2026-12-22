import type { INestApplication } from '@nestjs/common';
import { CreateBucketCommand, PutBucketPolicyCommand, S3Client } from '@aws-sdk/client-s3';
import { createTRPCClient, httpLink, TRPCClientError } from '@trpc/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { APP_ERROR_CODES } from '@repo/shared';
import { createApp } from '../src/bootstrap/create-app';
import { subscribeLogLines } from '../src/bootstrap/http-logger';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { S3ObjectStorage } from '../src/modules/uploads/object-storage';
import type { AppRouter } from '../src/trpc/app-router';
import { createSignedUser, type SignedUser } from './fixtures/signed-user';

const MINIO_ENDPOINT = process.env.MINIO_ENDPOINT;
const MINIO_ACCESS_KEY = process.env.MINIO_ROOT_USER ?? '';
const MINIO_SECRET = process.env.MINIO_ROOT_PASSWORD ?? '';
const BUCKET = 'cardhub-uploads-e2e';

const OSS_KEYS = [
  'OSS_ENDPOINT',
  'OSS_REGION',
  'OSS_BUCKET',
  'OSS_ACCESS_KEY_ID',
  'OSS_ACCESS_KEY_SECRET',
  'OSS_PUBLIC_BASE_URL',
] as const;

type OssKey = (typeof OSS_KEYS)[number];

// Locally without MinIO the suite is skipped. In CI it must run, so a missing
// MINIO_ENDPOINT fails instead of silently skipping the MinIO checks.
if (!MINIO_ENDPOINT && process.env.CI) {
  throw new Error('MINIO_ENDPOINT is required in CI for the uploads MinIO e2e');
}
const describeMinio = MINIO_ENDPOINT ? describe : describe.skip;

function client(app: INestApplication, token?: string) {
  const address = app.getHttpServer().address();
  if (typeof address !== 'object' || address === null) throw new Error('server not listening');
  return createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: 'http://127.0.0.1:' + String(address.port) + '/trpc',
        headers: token ? { authorization: 'Bearer ' + token } : {},
      }),
    ],
  });
}

async function errorOf(promise: Promise<unknown>): Promise<{ code: string; appCode: unknown }> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof TRPCClientError) {
      const data: unknown = error.data;
      const code =
        typeof data === 'object' && data !== null && 'code' in data ? String(data.code) : '';
      const appCode =
        typeof data === 'object' && data !== null && 'appCode' in data ? data.appCode : undefined;
      return { code, appCode };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

function keyOf(publicUrl: string): string {
  const marker = '/' + BUCKET + '/';
  const index = publicUrl.indexOf(marker);
  return index < 0 ? '' : publicUrl.slice(index + marker.length);
}

describeMinio('uploads.createPresignedPut against MinIO (CH-208)', () => {
  jest.setTimeout(60_000);
  let app: INestApplication;
  const previous = new Map<OssKey | 'ENV_NAME', string | undefined>();
  const logs: string[] = [];
  let unsubscribe: (() => void) | undefined;
  let member: SignedUser;
  const endpoint = MINIO_ENDPOINT ?? '';
  const publicBase = endpoint.replace(/\/+$/, '') + '/' + BUCKET;

  beforeAll(async () => {
    const admin = new S3Client({
      endpoint,
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: { accessKeyId: MINIO_ACCESS_KEY, secretAccessKey: MINIO_SECRET },
    });
    await admin.send(new CreateBucketCommand({ Bucket: BUCKET })).catch((error: unknown) => {
      const name = error instanceof Error ? error.name : '';
      if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw error;
    });
    await admin.send(
      new PutBucketPolicyCommand({
        Bucket: BUCKET,
        Policy: JSON.stringify({
          Version: '2012-10-17',
          Statement: [
            {
              Effect: 'Allow',
              Principal: { AWS: ['*'] },
              Action: ['s3:GetObject'],
              Resource: ['arn:aws:s3:::' + BUCKET + '/*'],
            },
          ],
        }),
      }),
    );
    admin.destroy();

    const values: Record<OssKey, string> = {
      OSS_ENDPOINT: endpoint,
      OSS_REGION: 'us-east-1',
      OSS_BUCKET: BUCKET,
      OSS_ACCESS_KEY_ID: MINIO_ACCESS_KEY,
      OSS_ACCESS_KEY_SECRET: MINIO_SECRET,
      OSS_PUBLIC_BASE_URL: publicBase,
    };
    for (const key of OSS_KEYS) {
      previous.set(key, process.env[key]);
      process.env[key] = values[key];
    }
    // MinIO is served over http, which is only allowed for an explicit
    // staging, development or test ENV_NAME.
    previous.set('ENV_NAME', process.env.ENV_NAME);
    process.env.ENV_NAME = 'test';
    unsubscribe = subscribeLogLines((line) => logs.push(line));
    app = await createApp({
      rateLimitPrefix: 'cardhub:rl:test:' + randomUUID() + ':',
      rateLimitOverrides: { uploadCreatePresignedPut: { limit: 30, windowMs: 60_000 } },
    });
    await app.init();
    await app.listen(0);
    member = await createSignedUser(app);
  });

  afterAll(async () => {
    unsubscribe?.();
    await app?.close();
    for (const key of [...OSS_KEYS, 'ENV_NAME'] as const) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  async function makeAdmin(banned: boolean): Promise<SignedUser> {
    const user = await createSignedUser(app, { banned });
    await app.get(PrismaService).user.update({ where: { id: user.id }, data: { role: 'admin' } });
    return user;
  }

  it('AC33-1: a listing webp upload PUT returns 200 and GET publicUrl returns the same bytes', async () => {
    const bytes = Buffer.alloc(1_000_000, 7);
    const signed = await client(app, member.token).uploads.createPresignedPut.mutate({
      purpose: 'listing',
      contentType: 'image/webp',
      size: bytes.length,
    });
    expect(keyOf(signed.publicUrl)).toMatch(
      new RegExp('^listing/' + member.id + '/[0-9]{6}/[0-9a-f-]{36}\\.webp$'),
    );
    const ttl = Date.parse(signed.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(10 * 60_000 + 5_000);

    const put = await fetch(signed.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/webp' },
      body: bytes,
    });
    expect(put.status).toBe(200);
    const get = await fetch(signed.publicUrl);
    expect(get.status).toBe(200);
    expect(Buffer.from(await get.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it('a presigned URL can be PUT again while it is still valid', async () => {
    const bytes = Buffer.alloc(1000, 3);
    const signed = await client(app, member.token).uploads.createPresignedPut.mutate({
      purpose: 'listing',
      contentType: 'image/webp',
      size: bytes.length,
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const put = await fetch(signed.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'image/webp' },
        body: bytes,
      });
      expect(put.status).toBe(200);
    }
    const get = await fetch(signed.publicUrl);
    expect(get.status).toBe(200);
    expect(Buffer.from(await get.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it('AC33-2: a PUT with a different size or type is rejected with 403', async () => {
    const signed = await client(app, member.token).uploads.createPresignedPut.mutate({
      purpose: 'listing',
      contentType: 'image/webp',
      size: 1_000_000,
    });
    const wrongSize = await fetch(signed.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/webp' },
      body: Buffer.alloc(2_000_000, 1),
    });
    expect(wrongSize.status).toBe(403);
    const wrongType = await fetch(signed.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: Buffer.alloc(1_000_000, 1),
    });
    expect(wrongType.status).toBe(403);
  });

  it('AC33-2: an expired presigned URL is rejected with 403', async () => {
    const storage = new S3ObjectStorage({
      endpoint,
      region: 'us-east-1',
      bucket: BUCKET,
      accessKeyId: MINIO_ACCESS_KEY,
      accessKeySecret: MINIO_SECRET,
      publicBaseUrl: publicBase,
    });
    const signed = await storage.presignPut({
      objectKey: 'listing/' + member.id + '/202612/' + randomUUID() + '.webp',
      contentType: 'image/webp',
      contentLength: 10,
      expiresInSeconds: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const put = await fetch(signed.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/webp' },
      body: Buffer.alloc(10, 1),
    });
    expect(put.status).toBe(403);
  });

  it('AC33-3: bad input is BAD_REQUEST', async () => {
    const api = client(app, member.token);
    const bad = [
      { purpose: 'listing', contentType: 'image/gif', size: 1000 },
      { purpose: 'listing', contentType: 'image/webp', size: 5_242_881 },
      { purpose: 'listing', contentType: 'image/webp', size: 0 },
      { purpose: 'listing', contentType: 'image/webp', size: -1 },
    ];
    for (const input of bad) {
      const response = await request(app.getHttpServer())
        .post('/trpc/uploads.createPresignedPut')
        .set('Authorization', 'Bearer ' + member.token)
        .send(input);
      expect(response.status).toBe(400);
      expect(response.body.error.data.code).toBe('BAD_REQUEST');
    }
    expect(api).toBeDefined();
  });

  it('AC33-3: a regular user cannot request card or series', async () => {
    const api = client(app, member.token);
    for (const purpose of ['card', 'series'] as const) {
      const error = await errorOf(
        api.uploads.createPresignedPut.mutate({ purpose, contentType: 'image/png', size: 1000 }),
      );
      expect(error).toEqual({ code: 'FORBIDDEN', appCode: APP_ERROR_CODES.FORBIDDEN });
    }
    const admin = await makeAdmin(false);
    const ok = await client(app, admin.token).uploads.createPresignedPut.mutate({
      purpose: 'series',
      contentType: 'image/png',
      size: 1000,
    });
    expect(keyOf(ok.publicUrl).startsWith('series/' + admin.id + '/')).toBe(true);
  });

  it('AC33-3: banned users, including a banned admin, are USER_BANNED', async () => {
    const banned = await createSignedUser(app, { banned: true });
    const bannedAdmin = await makeAdmin(true);
    const cases: Array<[SignedUser, 'listing' | 'card' | 'series']> = [
      [banned, 'listing'],
      [banned, 'card'],
      [bannedAdmin, 'card'],
      [bannedAdmin, 'series'],
    ];
    for (const [user, purpose] of cases) {
      const error = await errorOf(
        client(app, user.token).uploads.createPresignedPut.mutate({
          purpose,
          contentType: 'image/png',
          size: 1000,
        }),
      );
      expect(error).toEqual({ code: 'FORBIDDEN', appCode: APP_ERROR_CODES.USER_BANNED });
    }
  });

  it('AC33-3: a signed-out caller is UNAUTHORIZED', async () => {
    const error = await errorOf(
      client(app).uploads.createPresignedPut.mutate({
        purpose: 'listing',
        contentType: 'image/png',
        size: 1000,
      }),
    );
    expect(error.code).toBe('UNAUTHORIZED');
  });

  it('error paths: malformed JSON is 400 and an oversized body is 413, without internal text', async () => {
    const bad = await request(app.getHttpServer())
      .post('/trpc/uploads.createPresignedPut')
      .set('Content-Type', 'application/json')
      .set('Authorization', 'Bearer ' + member.token)
      .send('{"purpose":"listing",');
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toMatch(/SyntaxError|JSON\.parse|at .*\.ts/);
    const big = await request(app.getHttpServer())
      .post('/trpc/uploads.createPresignedPut')
      .set('Content-Type', 'application/json')
      .set('Authorization', 'Bearer ' + member.token)
      .send(
        JSON.stringify({
          purpose: 'listing',
          contentType: 'image/png',
          size: 1,
          pad: 'x'.repeat(2_000_000),
        }),
      );
    expect(big.status).toBe(413);
  });

  it('AC33-4: logs contain neither the secret nor signature parameters', async () => {
    const text = logs.join('\n');
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain(MINIO_SECRET);
    expect(text.toLowerCase()).not.toContain('x-amz-signature=');
    expect(text.toLowerCase()).not.toContain('x-amz-credential=');
  });
});

describe('uploads.createPresignedPut without storage env', () => {
  const previous = new Map<OssKey | 'ENV_NAME', string | undefined>();
  let app: INestApplication;

  beforeAll(async () => {
    for (const key of OSS_KEYS) {
      previous.set(key, process.env[key]);
      delete process.env[key];
    }
    app = await createApp({ rateLimitPrefix: 'cardhub:rl:test:' + randomUUID() + ':' });
    await app.init();
    await app.listen(0);
  });

  afterAll(async () => {
    await app?.close();
    for (const key of OSS_KEYS) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('AC33-3: the api starts and the endpoint returns UPLOADS_NOT_CONFIGURED', async () => {
    const health = await request(app.getHttpServer()).get('/health');
    expect(health.status).toBe(200);
    const user = await createSignedUser(app);
    const error = await errorOf(
      client(app, user.token).uploads.createPresignedPut.mutate({
        purpose: 'listing',
        contentType: 'image/webp',
        size: 1000,
      }),
    );
    expect(error).toEqual({
      code: 'PRECONDITION_FAILED',
      appCode: APP_ERROR_CODES.UPLOADS_NOT_CONFIGURED,
    });
  });
});

describe('uploads.createPresignedPut with a malformed OSS_ENDPOINT', () => {
  const previous = new Map<OssKey | 'ENV_NAME', string | undefined>();
  let app: INestApplication;

  beforeAll(async () => {
    const values: Record<OssKey, string> = {
      OSS_ENDPOINT: 'http://[bad',
      OSS_REGION: 'us-east-1',
      OSS_BUCKET: BUCKET,
      OSS_ACCESS_KEY_ID: 'probe-access-key',
      OSS_ACCESS_KEY_SECRET: 'probe-secret-value',
      OSS_PUBLIC_BASE_URL: 'http://127.0.0.1:9000/' + BUCKET,
    };
    for (const key of OSS_KEYS) {
      previous.set(key, process.env[key]);
      process.env[key] = values[key];
    }
    previous.set('ENV_NAME', process.env.ENV_NAME);
    process.env.ENV_NAME = 'test';
    app = await createApp({ rateLimitPrefix: 'cardhub:rl:test:' + randomUUID() + ':' });
    await app.init();
    await app.listen(0);
  });

  afterAll(async () => {
    await app?.close();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('returns 500 INTERNAL_SERVER_ERROR without the endpoint, credentials or parser text', async () => {
    const user = await createSignedUser(app);
    // Production responses carry no stack; assert the client-visible error there.
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const res = await request(app.getHttpServer())
        .post('/trpc/uploads.createPresignedPut')
        .set('Content-Type', 'application/json')
        .set('Authorization', 'Bearer ' + user.token)
        .send({ purpose: 'listing', contentType: 'image/png', size: 1000 });
      expect(res.status).toBe(500);
      const body = JSON.stringify(res.body);
      expect(body).toContain('INTERNAL_SERVER_ERROR');
      expect(body).not.toMatch(
        /Invalid URL|\[bad|probe-access-key|probe-secret-value|TypeError|stack|at .*\.ts/,
      );
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });
});

describe('uploads.createPresignedPut with ENV_NAME unset', () => {
  const previous = new Map<OssKey | 'ENV_NAME', string | undefined>();
  let app: INestApplication;

  beforeAll(async () => {
    const values: Record<OssKey, string> = {
      OSS_ENDPOINT: 'http://127.0.0.1:9000',
      OSS_REGION: 'us-east-1',
      OSS_BUCKET: BUCKET,
      OSS_ACCESS_KEY_ID: 'probe-access-key',
      OSS_ACCESS_KEY_SECRET: 'probe-secret-value',
      OSS_PUBLIC_BASE_URL: 'http://127.0.0.1:9000/' + BUCKET,
    };
    for (const key of OSS_KEYS) {
      previous.set(key, process.env[key]);
      process.env[key] = values[key];
    }
    previous.set('ENV_NAME', process.env.ENV_NAME);
    delete process.env.ENV_NAME;
    app = await createApp({ rateLimitPrefix: 'cardhub:rl:test:' + randomUUID() + ':' });
    await app.init();
    await app.listen(0);
  });

  afterAll(async () => {
    await app?.close();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('treats a missing ENV_NAME as production and refuses http storage with PRECONDITION_FAILED', async () => {
    const user = await createSignedUser(app);
    const error = await errorOf(
      client(app, user.token).uploads.createPresignedPut.mutate({
        purpose: 'listing',
        contentType: 'image/png',
        size: 1000,
      }),
    );
    expect(error).toEqual({
      code: 'PRECONDITION_FAILED',
      appCode: APP_ERROR_CODES.UPLOADS_NOT_CONFIGURED,
    });
  });
});
