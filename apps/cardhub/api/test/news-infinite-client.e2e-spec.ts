import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { QueryClient } from '@tanstack/react-query';
import { createTRPCClient, httpBatchLink } from '@trpc/client';
import { createTRPCQueryUtils } from '@trpc/react-query';
import { createApp } from '../src/bootstrap/create-app';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import type { AppRouter } from '../src/trpc/trpc.service';

/**
 * The web news list pages with tRPC's useInfiniteQuery, which sends direction
 * on every page request. This test goes through that same react-query infinite
 * path and a real @trpc/client over HTTP, so a strict input schema that rejects
 * direction fails here (mocked unit tests did not catch it).
 */
describe('news.list through the tRPC infinite query client (CH-214)', () => {
  jest.setTimeout(60_000);

  const mark = 'nwc' + Date.now().toString(36);
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;
  const sentInputs: string[] = [];
  let adminToken = '';

  beforeAll(async () => {
    app = await createApp();
    await app.init();
    await app.listen(0);
    prisma = app.get(PrismaService);
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = 'http://127.0.0.1:' + address.port;

    const author = await prisma.user.create({
      data: {
        email: mark + '@cardhub.test',
        username: mark,
        password: 'not-a-login',
        role: 'admin',
      },
    });
    // A draft sorts first for admins (updatedAt desc) and never shows publicly.
    await prisma.article.create({
      data: {
        slug: mark + '-draft',
        title: '草稿',
        summary: '摘要',
        body: '正文',
        status: 'DRAFT',
        authorId: author.id,
      },
    });
    const registered = await fetch(baseUrl + '/trpc/auth.register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.77' },
      body: JSON.stringify({
        email: mark + '-adm@cardhub.test',
        username: mark + 'adm',
        password: 'news-password',
      }),
    });
    const body = (await registered.json()) as {
      result: { data: { token: string; user: { id: string } } };
    };
    adminToken = body.result.data.token;
    await prisma.user.update({ where: { id: body.result.data.user.id }, data: { role: 'admin' } });

    for (const n of [1, 2, 3]) {
      await prisma.article.create({
        data: {
          slug: mark + '-' + n,
          title: '标题 ' + n,
          summary: '摘要',
          body: '正文',
          status: 'PUBLISHED',
          publishedAt: new Date(Date.UTC(2031, 0, n)),
          authorId: author.id,
        },
      });
    }
  });

  afterAll(async () => {
    await prisma.article.deleteMany({ where: { slug: { startsWith: mark } } });
    await prisma.user.deleteMany({ where: { username: { startsWith: mark } } });
    await app.close();
  });

  const recordingFetch: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    sentInputs.push(decodeURIComponent(url.searchParams.get('input') ?? ''));
    return fetch(input, init);
  };

  it('loads two pages of news.list with the direction key the client adds', async () => {
    const client = createTRPCClient<AppRouter>({
      links: [
        httpBatchLink({
          url: baseUrl + '/trpc',
          fetch: recordingFetch,
          headers: () => (adminToken ? { authorization: 'Bearer ' + adminToken } : {}),
        }),
      ],
    });
    const utils = createTRPCQueryUtils({ client, queryClient: new QueryClient() });

    const data = await utils.news.list.fetchInfinite(
      { limit: 1 },
      {
        pages: 2,
        getNextPageParam: (lastPage) => lastPage.nextCursor,
      },
    );

    expect(data.pages).toHaveLength(2);
    const slugs = data.pages.flatMap((page) => page.items.map((item) => item.slug));
    expect(slugs).toEqual([mark + '-3', mark + '-2']);
    expect(sentInputs).toHaveLength(2);
    for (const sent of sentInputs) expect(sent).toContain('"direction":"forward"');
  });

  it('loads two pages of admin.news.list, drafts included, through the same client', async () => {
    sentInputs.length = 0;
    const client = createTRPCClient<AppRouter>({
      links: [
        httpBatchLink({
          url: baseUrl + '/trpc',
          fetch: recordingFetch,
          headers: () => ({ authorization: 'Bearer ' + adminToken }),
        }),
      ],
    });
    const utils = createTRPCQueryUtils({ client, queryClient: new QueryClient() });

    const data = await utils.admin.news.list.fetchInfinite(
      { limit: 2 },
      {
        pages: 2,
        getNextPageParam: (lastPage) => lastPage.nextCursor,
      },
    );

    expect(data.pages).toHaveLength(2);
    const slugs = data.pages.flatMap((page) => page.items.map((item) => item.slug));
    expect(slugs.filter((slug) => slug.startsWith(mark))).toContain(mark + '-draft');
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(sentInputs).toHaveLength(2);
    for (const sent of sentInputs) expect(sent).toContain('"direction":"forward"');
  });
});
