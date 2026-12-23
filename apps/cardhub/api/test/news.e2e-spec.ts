import type { INestApplication } from '@nestjs/common';
import { APP_ERROR_CODES, ARTICLE_BODY_MAX, appErrorMessage } from '@repo/shared';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import { encodeNewsCursor } from '../src/modules/news/news-cursor';
import { PrismaService } from '../src/modules/prisma/prisma.service';

const VALIDATION = appErrorMessage('zh-CN', APP_ERROR_CODES.VALIDATION);
const MARK = `nw${Date.now().toString(36)}`;
const ORIGIN = 'http://127.0.0.1:5173';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resultData(body: unknown): Record<string, unknown> {
  if (!isRecord(body) || !isRecord(body.result) || !isRecord(body.result.data)) {
    throw new Error('expected a result object');
  }
  return body.result.data;
}

function readItems(data: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(data.items)) throw new Error('expected items');
  return data.items.filter(isRecord);
}

function readString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') throw new Error(`expected ${key}`);
  return value;
}

function errorData(body: unknown): Record<string, unknown> {
  if (!isRecord(body) || !isRecord(body.error) || !isRecord(body.error.data)) {
    throw new Error('expected an error');
  }
  return body.error.data;
}

function errorMessage(body: unknown): unknown {
  return isRecord(body) && isRecord(body.error) ? body.error.message : undefined;
}

function fieldErrors(body: unknown, field: string): unknown {
  const zodError = errorData(body).zodError;
  if (!isRecord(zodError) || !isRecord(zodError.fieldErrors)) return undefined;
  return zodError.fieldErrors[field];
}

function adminCatalogCode(body: unknown): unknown {
  const details = errorData(body).adminCatalogError;
  return isRecord(details) ? details.code : undefined;
}

function expectNoLeak(body: unknown): void {
  const serialized = JSON.stringify(body);
  expect(serialized).not.toMatch(
    /Prisma|prisma\.|node_modules|Unexpected token|SyntaxError|ZodError/,
  );
  expect(serialized).not.toMatch(/is not valid JSON|entity\.too\.large|at Object\.|Invocation/);
  expect(serialized).not.toContain('SELECT ');
}

describe('news articles and categories (CH-214)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken = '';
  let userToken = '';
  const previousOrigin = process.env.PUBLIC_WEB_ORIGIN;
  const categorySlug = `${MARK}-cat`;

  beforeAll(async () => {
    process.env.PUBLIC_WEB_ORIGIN = ORIGIN;
    app = await createApp();
    await app.init();
    await app.listen(0);
    prisma = app.get(PrismaService);
    const admin = await register('nwadm');
    const member = await register('nwusr');
    adminToken = admin.token;
    userToken = member.token;
    await prisma.user.update({ where: { id: admin.id }, data: { role: 'admin' } });
  });

  // Production error shape: no stack, so the leak checks read what clients get.
  let previousNodeEnv: string | undefined;
  beforeEach(() => {
    previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
  });

  afterEach(async () => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (!prisma) return;
    await prisma.article.deleteMany({ where: { slug: { startsWith: MARK } } });
    await prisma.newsCategory.deleteMany({ where: { slug: { startsWith: MARK } } });
  });

  afterAll(async () => {
    if (previousOrigin === undefined) delete process.env.PUBLIC_WEB_ORIGIN;
    else process.env.PUBLIC_WEB_ORIGIN = previousOrigin;
    await app?.close();
  });

  function post(path: string, body: unknown, token?: string, ip = '203.0.113.60') {
    const req = request(app.getHttpServer())
      .post(`/trpc/${path}`)
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', ip);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  }

  function get(path: string, input?: unknown, token?: string, ip = '203.0.113.61') {
    const req = request(app.getHttpServer()).get(`/trpc/${path}`).set('X-Forwarded-For', ip);
    if (input !== undefined) req.query({ input: JSON.stringify(input) });
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req;
  }

  async function register(label: string) {
    const suffix = `${Date.now().toString(36)}${label}`;
    const response = await post(
      'auth.register',
      {
        email: `${label}-${suffix}@cardhub.test`,
        username: `${label}${suffix}`.replace(/[^a-z0-9]/gi, '').slice(0, 24),
        password: 'news-password',
      },
      undefined,
      `198.51.100.${label.length + 40}`,
    );
    expect(response.status).toBe(200);
    const data = resultData(response.body);
    const user = data.user;
    if (!isRecord(user)) throw new Error('expected a user');
    return { token: readString(data, 'token'), id: readString(user, 'id') };
  }

  function article(suffix: string, extra: Record<string, unknown> = {}) {
    return {
      slug: `${MARK}-${suffix}`,
      title: `标题 ${suffix}`,
      summary: '摘要',
      body: '## 正文\n\n内容',
      ...extra,
    };
  }

  async function createArticle(suffix: string, extra: Record<string, unknown> = {}) {
    const response = await post('admin.news.create', article(suffix, extra), adminToken);
    expect(response.status).toBe(200);
    return resultData(response.body);
  }

  async function listSlugs(input?: unknown, token?: string): Promise<string[]> {
    const response = await get('news.list', input ?? { limit: 50 }, token);
    expect(response.status).toBe(200);
    return readItems(resultData(response.body))
      .map((row) => readString(row, 'slug'))
      .filter((slug) => slug.startsWith(MARK));
  }

  it('returns 401 without a session and 403 FORBIDDEN for a non-admin on every write', async () => {
    const writes: Array<[string, unknown]> = [
      ['admin.news.create', article('denied')],
      ['admin.news.update', article('denied')],
      ['admin.news.delete', { slug: `${MARK}-denied` }],
      ['admin.newsCategories.create', { slug: categorySlug, name: '栏目' }],
      ['admin.newsCategories.update', { slug: categorySlug, name: '栏目' }],
      ['admin.newsCategories.delete', { slug: categorySlug }],
    ];
    for (const [path, body] of writes) {
      const anonymous = await post(path, body);
      expect(anonymous.status).toBe(401);
      const member = await post(path, body, userToken);
      expect(member.status).toBe(403);
      expect(errorData(member.body).code).toBe('FORBIDDEN');
      expect(errorData(member.body).appCode).toBe(APP_ERROR_CODES.FORBIDDEN);
      expectNoLeak(member.body);
    }
    expect(await prisma.article.count({ where: { slug: { startsWith: MARK } } })).toBe(0);
    expect(await prisma.newsCategory.count({ where: { slug: { startsWith: MARK } } })).toBe(0);
  });

  it('keeps drafts out of the list, the detail, and the sitemap for visitors and members', async () => {
    const category = await post(
      'admin.newsCategories.create',
      { slug: categorySlug, name: '新闻' },
      adminToken,
    );
    expect(category.status).toBe(200);
    const published = await createArticle('live', { status: 'PUBLISHED', categorySlug });
    const draft = await createArticle('draft', { categorySlug });
    expect(published.status).toBe('PUBLISHED');
    expect(typeof published.publishedAt).toBe('string');
    expect(draft.status).toBe('DRAFT');
    expect(draft.publishedAt).toBeNull();

    expect(await listSlugs()).toEqual([`${MARK}-live`]);
    expect(await listSlugs({ categorySlug, limit: 50 }, userToken)).toEqual([`${MARK}-live`]);
    expect(await listSlugs({ categorySlug, limit: 50 }, adminToken)).toEqual([`${MARK}-live`]);
    expect(await listSlugs({ categorySlug: `${MARK}-nope`, limit: 50 })).toEqual([]);

    const detail = await get('news.bySlug', { slug: `${MARK}-live` });
    expect(detail.status).toBe(200);
    expect(resultData(detail.body)).toMatchObject({
      slug: `${MARK}-live`,
      body: '## 正文\n\n内容',
      category: { slug: categorySlug, name: '新闻' },
    });
    expect(resultData(detail.body)).not.toHaveProperty('authorId');

    for (const token of [undefined, userToken, 'not-a-token']) {
      const hidden = await get('news.bySlug', { slug: `${MARK}-draft` }, token);
      expect(hidden.status).toBe(404);
      expect(errorData(hidden.body).appCode).toBe(APP_ERROR_CODES.NOT_FOUND);
    }

    const preview = await get('news.bySlug', { slug: `${MARK}-draft` }, adminToken);
    expect(preview.status).toBe(200);
    expect(resultData(preview.body)).toMatchObject({ status: 'DRAFT', publishedAt: null });

    const sitemap = await request(app.getHttpServer()).get('/sitemap.xml');
    expect(sitemap.status).toBe(200);
    expect(sitemap.text).toContain(`<loc>${ORIGIN}/news/${MARK}-live</loc>`);
    expect(sitemap.text).not.toContain(`${MARK}-draft`);
  });

  it('stamps publishedAt on the first publish and keeps it through edits, DRAFT, and republish', async () => {
    await createArticle('flow');
    const slug = `${MARK}-flow`;
    const publish = await post(
      'admin.news.update',
      article('flow', { status: 'PUBLISHED' }),
      adminToken,
    );
    expect(publish.status).toBe(200);
    const first = resultData(publish.body).publishedAt;
    expect(typeof first).toBe('string');

    const edit = await post(
      'admin.news.update',
      article('flow', { status: 'PUBLISHED', title: '改过的标题' }),
      adminToken,
    );
    expect(resultData(edit.body)).toMatchObject({ title: '改过的标题', publishedAt: first });

    const back = await post('admin.news.update', article('flow', { status: 'DRAFT' }), adminToken);
    expect(resultData(back.body)).toMatchObject({ status: 'DRAFT', publishedAt: first });
    expect(await listSlugs()).toEqual([]);
    expect((await get('news.bySlug', { slug })).status).toBe(404);

    const again = await post(
      'admin.news.update',
      article('flow', { status: 'PUBLISHED' }),
      adminToken,
    );
    expect(resultData(again.body)).toMatchObject({ status: 'PUBLISHED', publishedAt: first });
    expect(await listSlugs()).toEqual([slug]);
  });

  it('cannot change a slug: a new-slug key is a 400 and an unknown slug is a 404 that creates nothing', async () => {
    await createArticle('fixed');
    const renamed = await post(
      'admin.news.update',
      { ...article('fixed'), newSlug: `${MARK}-renamed` },
      adminToken,
    );
    expect(renamed.status).toBe(400);
    expect(errorData(renamed.body).appCode).toBe(APP_ERROR_CODES.VALIDATION);
    expectNoLeak(renamed.body);

    const missing = await post('admin.news.update', article('renamed'), adminToken);
    expect(missing.status).toBe(404);
    expect(
      await prisma.article.findMany({
        where: { slug: { startsWith: MARK } },
        select: { slug: true },
      }),
    ).toEqual([{ slug: `${MARK}-fixed` }]);

    const taken = await post('admin.news.create', article('fixed'), adminToken);
    expect(taken.status).toBe(409);
    expect(errorData(taken.body).code).toBe('CONFLICT');
    expectNoLeak(taken.body);
  });

  it('refuses to delete a category that still has articles, then deletes it once empty', async () => {
    await post('admin.newsCategories.create', { slug: categorySlug, name: '攻略' }, adminToken);
    await createArticle('in-cat', { categorySlug });

    const refused = await post('admin.newsCategories.delete', { slug: categorySlug }, adminToken);
    expect(refused.status).toBe(409);
    expect(errorData(refused.body).code).toBe('CONFLICT');
    expect(adminCatalogCode(refused.body)).toBe('NEWS_CATEGORY_HAS_ARTICLES');
    expectNoLeak(refused.body);
    expect(await prisma.newsCategory.count({ where: { slug: categorySlug } })).toBe(1);

    const renamed = await post(
      'admin.newsCategories.update',
      { slug: categorySlug, name: '攻略与教学', sortOrder: 3 },
      adminToken,
    );
    expect(resultData(renamed.body)).toMatchObject({
      name: '攻略与教学',
      sortOrder: 3,
      articleCount: 1,
    });

    const removedArticle = await post('admin.news.delete', { slug: `${MARK}-in-cat` }, adminToken);
    expect(removedArticle.status).toBe(200);
    const deleted = await post('admin.newsCategories.delete', { slug: categorySlug }, adminToken);
    expect(deleted.status).toBe(200);
    const gone = await post('admin.newsCategories.delete', { slug: categorySlug }, adminToken);
    expect(gone.status).toBe(404);
    expect(adminCatalogCode(gone.body)).toBe('NEWS_CATEGORY_NOT_FOUND');

    const unknownCategory = await post(
      'admin.news.create',
      article('orphan', { categorySlug }),
      adminToken,
    );
    expect(unknownCategory.status).toBe(404);
    expect(adminCatalogCode(unknownCategory.body)).toBe('NEWS_CATEGORY_NOT_FOUND');
  });

  it('deletes an article with a content-delete audit row', async () => {
    const created = await createArticle('audit', { status: 'PUBLISHED' });
    const id = readString(created, 'id');
    const removed = await post('admin.news.delete', { slug: `${MARK}-audit` }, adminToken);
    expect(removed.status).toBe(200);
    expect(
      await prisma.auditLog.findFirst({ where: { targetId: id, action: 'CONTENT_DELETE' } }),
    ).toMatchObject({
      targetType: 'ARTICLE',
      targetLabel: '标题 audit',
    });
    expect((await get('news.bySlug', { slug: `${MARK}-audit` }, adminToken)).status).toBe(404);
    expect((await post('admin.news.delete', { slug: `${MARK}-audit` }, adminToken)).status).toBe(
      404,
    );
  });

  it('returns 400 without internal text for non-https links and oversize fields', async () => {
    {
      const cases: Array<{ input: Record<string, unknown>; field: string; message: string }> = [
        {
          input: article('bad', { sourceUrl: 'http://example.com/a' }),
          field: 'sourceUrl',
          message: 'source_url',
        },
        {
          input: article('bad', { sourceUrl: 'javascript:alert(1)' }),
          field: 'sourceUrl',
          message: 'source_url',
        },
        {
          input: article('bad', { coverUrl: 'http://cdn.example/a.webp' }),
          field: 'coverUrl',
          message: 'image_url',
        },
        {
          input: article('bad', { title: '题'.repeat(121) }),
          field: 'title',
          message: 'title_too_long',
        },
        {
          input: article('bad', { summary: '摘'.repeat(301) }),
          field: 'summary',
          message: 'summary_too_long',
        },
        {
          input: article('bad', { body: '文'.repeat(ARTICLE_BODY_MAX + 1) }),
          field: 'body',
          message: 'body_too_long',
        },
        {
          input: article('bad', { status: 'ARCHIVED' }),
          field: 'status',
          message: 'invalid_value',
        },
      ];
      for (const item of cases) {
        const response = await post('admin.news.create', item.input, adminToken);
        expect(response.status).toBe(400);
        expect(errorMessage(response.body)).toBe(VALIDATION);
        expect(errorData(response.body).appCode).toBe(APP_ERROR_CODES.VALIDATION);
        expect(fieldErrors(response.body, item.field)).toEqual(
          expect.arrayContaining([expect.any(String)]),
        );
        expectNoLeak(response.body);
      }
      const badCursor = await get('news.list', { cursor: 'not-a-cursor' });
      expect(badCursor.status).toBe(400);
      expectNoLeak(badCursor.body);
      expect(await prisma.article.count({ where: { slug: { startsWith: MARK } } })).toBe(0);
    }
  });

  it('keeps the shared 413 and bad-JSON 400 on the new write path', async () => {
    const tooLarge = await request(app.getHttpServer())
      .post('/trpc/admin.news.create')
      .set('Content-Type', 'application/json')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(JSON.stringify(article('huge', { body: 'x'.repeat(200_000) })));
    expect(tooLarge.status).toBe(413);
    expect(errorData(tooLarge.body).appCode).toBe(APP_ERROR_CODES.PAYLOAD_TOO_LARGE);
    expectNoLeak(tooLarge.body);

    const malformed = await request(app.getHttpServer())
      .post('/trpc/admin.news.create')
      .set('Content-Type', 'application/json')
      .set('Authorization', `Bearer ${adminToken}`)
      .send('{"slug":');
    expect(malformed.status).toBe(400);
    expectNoLeak(malformed.body);
  });

  it('pages by publishedAt desc with id as the tie-break, without repeats or gaps', async () => {
    for (const suffix of ['p1', 'p2', 'p3', 'p4']) {
      await createArticle(suffix, { status: 'PUBLISHED' });
    }
    const same = new Date('2031-01-01T00:00:00.000Z');
    await prisma.article.updateMany({
      where: { slug: { in: [`${MARK}-p1`, `${MARK}-p2`, `${MARK}-p3`] } },
      data: { publishedAt: same },
    });
    await prisma.article.update({
      where: { slug: `${MARK}-p4` },
      data: { publishedAt: new Date('2031-01-02T00:00:00.000Z') },
    });
    const rows = await prisma.article.findMany({
      where: { slug: { startsWith: MARK } },
      select: { id: true, slug: true, publishedAt: true },
    });
    const expected = [...rows]
      .sort((a, b) => {
        const time = (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0);
        if (time !== 0) return time;
        return a.id < b.id ? 1 : -1;
      })
      .map((row) => row.slug);
    expect(expected[0]).toBe(`${MARK}-p4`);

    const seen: string[] = [];
    let cursor: string | undefined = encodeNewsCursor({
      at: new Date('2031-01-03T00:00:00.000Z'),
      id: 'ffffffff-ffff-4fff-bfff-ffffffffffff',
    });
    for (let page = 0; page < 10 && cursor; page += 1) {
      const response = await get('news.list', { limit: 1, cursor });
      expect(response.status).toBe(200);
      const data = resultData(response.body);
      for (const row of readItems(data)) seen.push(readString(row, 'slug'));
      cursor = typeof data.nextCursor === 'string' ? data.nextCursor : undefined;
      if (seen.length >= expected.length) break;
    }
    expect(seen.slice(0, expected.length)).toEqual(expected);
  });

  describe('partial update (review 6388286915)', () => {
    const cover = 'https://cdn.example/cover.webp';
    const source = 'https://example.com/source';
    const catA = `${MARK}-pa`;
    const catB = `${MARK}-pb`;

    async function full(suffix: string, extra: Record<string, unknown> = {}) {
      return createArticle(suffix, {
        status: 'PUBLISHED',
        coverUrl: cover,
        categorySlug: catA,
        sourceUrl: source,
        ...extra,
      });
    }

    async function update(input: Record<string, unknown>) {
      return post('admin.news.update', input, adminToken);
    }

    async function stored(suffix: string) {
      const row = await prisma.article.findUniqueOrThrow({
        where: { slug: `${MARK}-${suffix}` },
        select: {
          slug: true,
          title: true,
          summary: true,
          body: true,
          coverUrl: true,
          status: true,
          publishedAt: true,
          sourceUrl: true,
          category: { select: { slug: true } },
        },
      });
      return { ...row, publishedAt: row.publishedAt?.toISOString() ?? null };
    }

    beforeEach(async () => {
      await post('admin.newsCategories.create', { slug: catA, name: 'A' }, adminToken);
      await post('admin.newsCategories.create', { slug: catB, name: 'B' }, adminToken);
    });

    it('changing only the title keeps PUBLISHED, publishedAt, cover, category, and sourceUrl', async () => {
      const created = await full('only-title');
      const before = await stored('only-title');
      const response = await update({ slug: `${MARK}-only-title`, title: '只改标题' });
      expect(response.status).toBe(200);
      expect(await stored('only-title')).toEqual({ ...before, title: '只改标题' });
      expect(before).toMatchObject({
        status: 'PUBLISHED',
        coverUrl: cover,
        sourceUrl: source,
        category: { slug: catA },
        publishedAt: created.publishedAt,
      });
      const publicView = await get('news.bySlug', { slug: `${MARK}-only-title` });
      expect(publicView.status).toBe(200);
      expect(await listSlugs()).toContain(`${MARK}-only-title`);
    });

    it('omitting status keeps PUBLISHED, and keeps DRAFT on a draft', async () => {
      await full('keep-pub');
      const pub = await update({
        slug: `${MARK}-keep-pub`,
        title: '标题',
        summary: '摘要',
        body: '正文',
      });
      expect(pub.status).toBe(200);
      expect((await stored('keep-pub')).status).toBe('PUBLISHED');

      await full('keep-draft', { status: 'DRAFT' });
      const draft = await update({ slug: `${MARK}-keep-draft`, title: '草稿标题' });
      expect(draft.status).toBe(200);
      expect(await stored('keep-draft')).toMatchObject({ status: 'DRAFT', publishedAt: null });
    });

    it('writes publishedAt on the first DRAFT to PUBLISHED switch and keeps it afterwards', async () => {
      await full('first-pub', { status: 'DRAFT' });
      const published = await update({ slug: `${MARK}-first-pub`, status: 'PUBLISHED' });
      expect(published.status).toBe(200);
      const first = (await stored('first-pub')).publishedAt;
      expect(typeof first).toBe('string');
      await update({ slug: `${MARK}-first-pub`, status: 'DRAFT' });
      await update({ slug: `${MARK}-first-pub`, title: '再改' });
      const again = await update({ slug: `${MARK}-first-pub`, status: 'PUBLISHED' });
      expect(again.status).toBe(200);
      expect(await stored('first-pub')).toMatchObject({ status: 'PUBLISHED', publishedAt: first });
    });

    it('clears each nullable field with an explicit null, leaving the others alone', async () => {
      await full('null-cover');
      expect((await update({ slug: `${MARK}-null-cover`, coverUrl: null })).status).toBe(200);
      expect(await stored('null-cover')).toMatchObject({
        coverUrl: null,
        sourceUrl: source,
        category: { slug: catA },
      });

      await full('null-cat');
      expect((await update({ slug: `${MARK}-null-cat`, categorySlug: null })).status).toBe(200);
      expect(await stored('null-cat')).toMatchObject({
        coverUrl: cover,
        sourceUrl: source,
        category: null,
      });

      await full('null-source');
      expect((await update({ slug: `${MARK}-null-source`, sourceUrl: null })).status).toBe(200);
      expect(await stored('null-source')).toMatchObject({
        coverUrl: cover,
        sourceUrl: null,
        category: { slug: catA },
      });

      await full('empty-strings');
      expect(
        (
          await update({
            slug: `${MARK}-empty-strings`,
            coverUrl: '',
            sourceUrl: '',
            categorySlug: '',
          })
        ).status,
      ).toBe(200);
      expect(await stored('empty-strings')).toMatchObject({
        coverUrl: null,
        sourceUrl: null,
        category: null,
      });
    });

    it('can move an article to another category without touching other fields', async () => {
      await full('move-cat');
      expect((await update({ slug: `${MARK}-move-cat`, categorySlug: catB })).status).toBe(200);
      expect(await stored('move-cat')).toMatchObject({
        category: { slug: catB },
        coverUrl: cover,
        sourceUrl: source,
        status: 'PUBLISHED',
      });
      const unknown = await update({ slug: `${MARK}-move-cat`, categorySlug: `${MARK}-none` });
      expect(unknown.status).toBe(404);
      expect(adminCatalogCode(unknown.body)).toBe('NEWS_CATEGORY_NOT_FOUND');
    });

    it('rejects null on title, summary, body, and status with 400', async () => {
      await full('non-null');
      const before = await stored('non-null');
      for (const field of ['title', 'summary', 'body', 'status']) {
        const response = await update({ slug: `${MARK}-non-null`, [field]: null });
        expect(response.status).toBe(400);
        expect(errorData(response.body).appCode).toBe(APP_ERROR_CODES.VALIDATION);
        expect(fieldErrors(response.body, field)).toEqual(
          expect.arrayContaining([expect.any(String)]),
        );
        expectNoLeak(response.body);
      }
      expect(await stored('non-null')).toEqual(before);
    });

    it('still refuses a new slug and an unknown slug on update', async () => {
      await full('slug-key');
      const renamed = await update({ slug: `${MARK}-slug-key`, newSlug: `${MARK}-other` });
      expect(renamed.status).toBe(400);
      expect((await update({ slug: `${MARK}-missing`, title: 'x' })).status).toBe(404);
    });

    it('category update keeps an omitted name or sortOrder', async () => {
      const slug = `${MARK}-sort`;
      await post('admin.newsCategories.create', { slug, name: '原名', sortOrder: 7 }, adminToken);
      const nameOnly = await post(
        'admin.newsCategories.update',
        { slug, name: '新名' },
        adminToken,
      );
      expect(nameOnly.status).toBe(200);
      expect(resultData(nameOnly.body)).toMatchObject({ name: '新名', sortOrder: 7 });
      const sortOnly = await post(
        'admin.newsCategories.update',
        { slug, sortOrder: 2 },
        adminToken,
      );
      expect(sortOnly.status).toBe(200);
      expect(resultData(sortOnly.body)).toMatchObject({ name: '新名', sortOrder: 2 });
      const none = await post('admin.newsCategories.update', { slug }, adminToken);
      expect(resultData(none.body)).toMatchObject({ name: '新名', sortOrder: 2 });
      expect(
        (await post('admin.newsCategories.update', { slug, sortOrder: null }, adminToken)).status,
      ).toBe(400);
      expect(
        (await post('admin.newsCategories.update', { slug: `${MARK}-nope` }, adminToken)).status,
      ).toBe(404);
    });
  });

  describe('concurrent unpublish and title edit (review 6388538014)', () => {
    const ROUNDS = 40;

    it('keeps the article DRAFT and the new title in every round', async () => {
      const lost: number[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const suffix = `cc-${round}`;
        const slug = `${MARK}-${suffix}`;
        await createArticle(suffix, { status: 'PUBLISHED' });
        const title = `并发标题 ${round}`;
        const [unpublish, retitle] = await Promise.all([
          post('admin.news.update', { slug, status: 'DRAFT' }, adminToken),
          post('admin.news.update', { slug, title }, adminToken),
        ]);
        expect(unpublish.status).toBe(200);
        expect(retitle.status).toBe(200);
        const row = await prisma.article.findUniqueOrThrow({
          where: { slug },
          select: { status: true, title: true, publishedAt: true },
        });
        if (row.status !== 'DRAFT' || row.title !== title || row.publishedAt === null) {
          lost.push(round);
        }
        if ((await get('news.bySlug', { slug })).status !== 404) lost.push(-round - 1);
      }
      expect(lost).toEqual([]);
    });

    it('stamps publishedAt once when two first publishes race', async () => {
      const slug = `${MARK}-cc-first`;
      await createArticle('cc-first');
      const results = await Promise.all([
        post('admin.news.update', { slug, status: 'PUBLISHED' }, adminToken),
        post('admin.news.update', { slug, status: 'PUBLISHED', title: '并发发布' }, adminToken),
      ]);
      for (const result of results) expect(result.status).toBe(200);
      const row = await prisma.article.findUniqueOrThrow({
        where: { slug },
        select: { status: true, publishedAt: true },
      });
      expect(row.status).toBe('PUBLISHED');
      expect(row.publishedAt).not.toBeNull();
    });
  });

  describe('§9 admin list, category lists, banned preview (CH-214 Web)', () => {
    async function adminSlugs(input: unknown): Promise<{ slugs: string[]; next: unknown }> {
      const response = await get('admin.news.list', input, adminToken);
      expect(response.status).toBe(200);
      const data = resultData(response.body);
      return {
        slugs: readItems(data)
          .map((row) => readString(row, 'slug'))
          .filter((slug) => slug.startsWith(MARK)),
        next: data.nextCursor,
      };
    }

    it('lists drafts and published rows for admins only, filtered by status', async () => {
      await createArticle('a-draft');
      await createArticle('a-live', { status: 'PUBLISHED' });
      const all = await adminSlugs({ limit: 50 });
      expect(new Set(all.slugs)).toEqual(new Set([MARK + '-a-draft', MARK + '-a-live']));
      expect((await adminSlugs({ status: 'DRAFT', limit: 50 })).slugs).toEqual([MARK + '-a-draft']);
      expect((await adminSlugs({ status: 'PUBLISHED', limit: 50 })).slugs).toEqual([
        MARK + '-a-live',
      ]);

      for (const path of ['admin.news.list', 'admin.newsCategories.list']) {
        expect((await get(path)).status).toBe(401);
        const member = await get(path, undefined, userToken);
        expect(member.status).toBe(403);
        expect(errorData(member.body).code).toBe('FORBIDDEN');
        expectNoLeak(member.body);
      }
    });

    it('accepts the direction key that web infinite queries send', async () => {
      await createArticle('d-live', { status: 'PUBLISHED' });
      const admin = await adminSlugs({ limit: 50, direction: 'forward' });
      expect(admin.slugs).toEqual([MARK + '-d-live']);
      const pub = await get('news.list', { limit: 50, direction: 'forward' });
      expect(pub.status).toBe(200);
      expect(readItems(resultData(pub.body)).map((row) => readString(row, 'slug'))).toContain(
        MARK + '-d-live',
      );
    });

    it('pages by updatedAt desc with id as the tie-break, without repeats or gaps', async () => {
      for (const suffix of ['u1', 'u2', 'u3', 'u4']) await createArticle(suffix);
      const same = new Date('2031-02-01T00:00:00.000Z');
      // An explicit updatedAt overrides @updatedAt, so ties can be staged.
      await prisma.article.updateMany({
        where: { slug: { in: [MARK + '-u1', MARK + '-u2', MARK + '-u3'] } },
        data: { updatedAt: same },
      });
      await prisma.article.update({
        where: { slug: MARK + '-u4' },
        data: { updatedAt: new Date('2031-02-02T00:00:00.000Z') },
      });
      const rows = await prisma.article.findMany({
        where: { slug: { startsWith: MARK } },
        select: { id: true, slug: true, updatedAt: true },
      });
      const expected = [...rows]
        .sort((a, b) => {
          const time = b.updatedAt.getTime() - a.updatedAt.getTime();
          if (time !== 0) return time;
          return a.id < b.id ? 1 : -1;
        })
        .map((row) => row.slug);
      expect(expected[0]).toBe(MARK + '-u4');

      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const response = await get(
          'admin.news.list',
          { limit: 1, ...(cursor ? { cursor } : {}) },
          adminToken,
        );
        expect(response.status).toBe(200);
        const data = resultData(response.body);
        for (const row of readItems(data)) seen.push(readString(row, 'slug'));
        cursor = typeof data.nextCursor === 'string' ? data.nextCursor : undefined;
        if (!cursor || seen.length >= expected.length) break;
      }
      expect(seen.slice(0, expected.length)).toEqual(expected);

      const bad = await get('admin.news.list', { cursor: 'not+a+cursor' }, adminToken);
      expect(bad.status).toBe(400);
      expectNoLeak(bad.body);
    });

    it('lists categories publicly by sortOrder then slug, and with articleCount for admins', async () => {
      for (const [suffix, sortOrder] of [
        ['c-b', 1],
        ['c-a', 1],
        ['c-z', 0],
      ] as const) {
        const created = await post(
          'admin.newsCategories.create',
          { slug: MARK + '-' + suffix, name: '栏目 ' + suffix, sortOrder },
          adminToken,
        );
        expect(created.status).toBe(200);
      }
      await createArticle('in-a', { categorySlug: MARK + '-c-a' });
      await createArticle('in-a2', { categorySlug: MARK + '-c-a', status: 'PUBLISHED' });

      const publicList = await get('news.categories.list');
      expect(publicList.status).toBe(200);
      const body: unknown = publicList.body;
      if (!isRecord(body) || !isRecord(body.result) || !Array.isArray(body.result.data)) {
        throw new Error('expected an array');
      }
      const mine = body.result.data.filter(
        (row: unknown) => isRecord(row) && String(row.slug).startsWith(MARK),
      );
      expect(mine).toEqual([
        { slug: MARK + '-c-z', name: '栏目 c-z', sortOrder: 0 },
        { slug: MARK + '-c-a', name: '栏目 c-a', sortOrder: 1 },
        { slug: MARK + '-c-b', name: '栏目 c-b', sortOrder: 1 },
      ]);

      const adminList = await get('admin.newsCategories.list', undefined, adminToken);
      expect(adminList.status).toBe(200);
      const adminBody: unknown = adminList.body;
      if (
        !isRecord(adminBody) ||
        !isRecord(adminBody.result) ||
        !Array.isArray(adminBody.result.data)
      ) {
        throw new Error('expected an array');
      }
      const adminMine = adminBody.result.data
        .filter((row: unknown) => isRecord(row) && String(row.slug).startsWith(MARK))
        .map((row: Record<string, unknown>) => [row.slug, row.articleCount]);
      expect(adminMine).toEqual([
        [MARK + '-c-z', 0],
        [MARK + '-c-a', 2],
        [MARK + '-c-b', 0],
      ]);
    });

    it('hides a draft from a banned admin with 404, and shows it again after unban', async () => {
      await createArticle('ban-draft');
      const banned = await register('nwban');
      await prisma.user.update({ where: { id: banned.id }, data: { role: 'admin' } });
      const before = await get('news.bySlug', { slug: MARK + '-ban-draft' }, banned.token);
      expect(before.status).toBe(200);

      await prisma.user.update({ where: { id: banned.id }, data: { bannedAt: new Date() } });
      const hidden = await get('news.bySlug', { slug: MARK + '-ban-draft' }, banned.token);
      expect(hidden.status).toBe(404);
      expect(errorData(hidden.body).appCode).toBe(APP_ERROR_CODES.NOT_FOUND);
      expectNoLeak(hidden.body);
      // admin.news.list for a banned admin is #362's adminProcedure rule, tested there.

      await prisma.user.update({ where: { id: banned.id }, data: { bannedAt: null } });
      const back = await get('news.bySlug', { slug: MARK + '-ban-draft' }, banned.token);
      expect(back.status).toBe(200);
    });
  });
});
