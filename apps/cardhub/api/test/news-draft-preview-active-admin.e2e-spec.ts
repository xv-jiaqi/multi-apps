import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { APP_ERROR_CODES } from '@repo/shared';
import { createTRPCClient, httpBatchLink, TRPCClientError } from '@trpc/client';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import type { AppRouter } from '../src/trpc/trpc.service';

const PASSWORD = 'news-draft-preview-password';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function appCodeOf(error: unknown): unknown {
  if (!(error instanceof TRPCClientError)) return undefined;
  const data: unknown = error.data;
  return isRecord(data) ? data.appCode : undefined;
}

// Item 29: news.bySlug lets an admin preview a draft. A banned admin keeps only
// what CH-209 §1-1 allows any banned user, so the preview needs an active admin.
describe('news.bySlug draft preview needs an active admin (item 29)', () => {
  jest.setTimeout(60_000);

  const mark = 'ndp' + Date.now().toString(36);
  const draftSlug = mark + '-draft';
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;
  const tokens: Record<'activeAdmin' | 'bannedAdmin' | 'member', string> = {
    activeAdmin: '',
    bannedAdmin: '',
    member: '',
  };

  async function register(label: string): Promise<{ id: string; token: string }> {
    const response = await request(app.getHttpServer())
      .post('/trpc/auth.register')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', '198.51.100.90')
      .send({
        email: `${mark}-${label}@cardhub.test`,
        username: `${mark}${label}`,
        password: PASSWORD,
      });
    expect(response.status).toBe(200);
    const body: unknown = response.body;
    const result = isRecord(body) ? body.result : undefined;
    const data = isRecord(result) ? result.data : undefined;
    const user = isRecord(data) ? data.user : undefined;
    if (
      !isRecord(data) ||
      !isRecord(user) ||
      typeof data.token !== 'string' ||
      typeof user.id !== 'string'
    ) {
      throw new Error('expected a registered user');
    }
    return { id: user.id, token: data.token };
  }

  async function login(label: string): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/trpc/auth.login')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', '198.51.100.91')
      .send({ identifier: `${mark}-${label}@cardhub.test`, password: PASSWORD });
    expect(response.status).toBe(200);
    const body: unknown = response.body;
    const result = isRecord(body) ? body.result : undefined;
    const data = isRecord(result) ? result.data : undefined;
    if (!isRecord(data) || typeof data.token !== 'string')
      throw new Error('expected a login token');
    return data.token;
  }

  function client(token?: string) {
    return createTRPCClient<AppRouter>({
      links: [
        httpBatchLink({
          url: baseUrl + '/trpc',
          headers: token ? { authorization: `Bearer ${token}` } : {},
        }),
      ],
    });
  }

  beforeAll(async () => {
    app = await createApp();
    await app.init();
    await app.listen(0);
    prisma = app.get(PrismaService);
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = 'http://127.0.0.1:' + address.port;

    const activeAdmin = await register('act');
    const bannedAdmin = await register('ban');
    const member = await register('mem');
    await prisma.user.update({ where: { id: activeAdmin.id }, data: { role: 'admin' } });
    await prisma.user.update({
      where: { id: bannedAdmin.id },
      data: { role: 'admin', bannedAt: new Date(), tokenVersion: { increment: 1 } },
    });
    tokens.activeAdmin = activeAdmin.token;
    // CH-209 §1-1: a banned account can log in again with its password.
    tokens.bannedAdmin = await login('ban');
    tokens.member = member.token;

    await prisma.article.create({
      data: {
        slug: draftSlug,
        title: '草稿',
        summary: '摘要',
        body: '正文',
        status: 'DRAFT',
        authorId: activeAdmin.id,
      },
    });
  });

  afterAll(async () => {
    await prisma.article.deleteMany({ where: { slug: { startsWith: mark } } });
    await prisma.user.deleteMany({ where: { username: { startsWith: mark } } });
    await app.close();
  });

  it('lets an active admin preview the draft', async () => {
    const article = await client(tokens.activeAdmin).news.bySlug.query({ slug: draftSlug });
    expect(article).toMatchObject({ slug: draftSlug, status: 'DRAFT' });
  });

  it('hides the draft from a banned admin with NOT_FOUND', async () => {
    const error = await client(tokens.bannedAdmin)
      .news.bySlug.query({ slug: draftSlug })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TRPCClientError);
    expect(appCodeOf(error)).toBe(APP_ERROR_CODES.NOT_FOUND);
  });

  it('hides the draft from a member and from a visitor with NOT_FOUND', async () => {
    for (const token of [tokens.member, undefined]) {
      const error = await client(token)
        .news.bySlug.query({ slug: draftSlug })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(TRPCClientError);
      expect(appCodeOf(error)).toBe(APP_ERROR_CODES.NOT_FOUND);
    }
  });
});
