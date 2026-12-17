import { describe, expect, it } from 'vitest';
import '../configure-zod';
import {
  ARTICLE_BODY_MAX,
  ARTICLE_SUMMARY_MAX,
  ARTICLE_TITLE_MAX,
  NEWS_CURSOR_MAX,
  NEWS_LIST_LIMIT_MAX,
  articleSlugInput,
  articleUpdateInput,
  articleUpsertInput,
  newsCategoryUpdateInput,
  isHttpsLink,
  newsCategoryUpsertInput,
  adminNewsListInput,
  newsListInput,
} from './index';

const valid = {
  slug: 'pack-review',
  title: '新系列开箱',
  summary: '一句话摘要',
  body: '## 正文',
};

function issueMessages(result: { success: boolean; error?: { issues: { message: string }[] } }) {
  return result.success ? [] : (result.error?.issues.map((issue) => issue.message) ?? []);
}

describe('articleUpsertInput', () => {
  it('defaults to DRAFT so an article is never published by omission', () => {
    const parsed = articleUpsertInput.parse(valid);
    expect(parsed.status).toBe('DRAFT');
  });

  it('accepts the length caps and rejects one character over each', () => {
    expect(
      articleUpsertInput.safeParse({
        ...valid,
        title: '题'.repeat(ARTICLE_TITLE_MAX),
        summary: '摘'.repeat(ARTICLE_SUMMARY_MAX),
        body: '文'.repeat(ARTICLE_BODY_MAX),
      }).success,
    ).toBe(true);
    expect(
      issueMessages(
        articleUpsertInput.safeParse({ ...valid, title: '题'.repeat(ARTICLE_TITLE_MAX + 1) }),
      ),
    ).toEqual(['title_too_long']);
    expect(
      issueMessages(
        articleUpsertInput.safeParse({ ...valid, summary: '摘'.repeat(ARTICLE_SUMMARY_MAX + 1) }),
      ),
    ).toEqual(['summary_too_long']);
    expect(
      issueMessages(
        articleUpsertInput.safeParse({ ...valid, body: '文'.repeat(ARTICLE_BODY_MAX + 1) }),
      ),
    ).toEqual(['body_too_long']);
  });

  it('rejects blank title, summary, and body after trim', () => {
    expect(
      issueMessages(
        articleUpsertInput.safeParse({ ...valid, title: '  ', summary: ' ', body: '' }),
      ),
    ).toEqual(['title_required', 'summary_required', 'body_required']);
  });

  it.each(['http://example.com/a', 'javascript:alert(1)', 'https://', 'https:// x.com', 'ftp://x'])(
    'rejects sourceUrl %s',
    (sourceUrl) => {
      expect(issueMessages(articleUpsertInput.safeParse({ ...valid, sourceUrl }))).toEqual([
        'source_url',
      ]);
    },
  );

  it('accepts an https sourceUrl and an empty one', () => {
    expect(
      articleUpsertInput.safeParse({ ...valid, sourceUrl: 'https://example.com/a?b=1' }).success,
    ).toBe(true);
    expect(articleUpsertInput.safeParse({ ...valid, sourceUrl: '' }).success).toBe(true);
  });

  it('uses the series cover rule for coverUrl', () => {
    expect(
      articleUpsertInput.safeParse({ ...valid, coverUrl: 'https://cdn.example/a.webp' }).success,
    ).toBe(true);
    expect(articleUpsertInput.safeParse({ ...valid, coverUrl: 'gradient:sunset' }).success).toBe(
      true,
    );
    expect(articleUpsertInput.safeParse({ ...valid, coverUrl: '' }).success).toBe(true);
    expect(
      issueMessages(
        articleUpsertInput.safeParse({ ...valid, coverUrl: 'http://cdn.example/a.webp' }),
      ),
    ).toEqual(['image_url']);
  });

  it('rejects unknown keys, so an update cannot carry a new slug', () => {
    const parsed = articleUpsertInput.safeParse({ ...valid, newSlug: 'renamed' });
    expect(parsed.success).toBe(false);
    expect(articleSlugInput.safeParse({ slug: 'a', id: 'x' }).success).toBe(false);
  });

  it('rejects a category slug that is not kebab-case', () => {
    expect(articleUpsertInput.safeParse({ ...valid, categorySlug: 'Not Slug' }).success).toBe(
      false,
    );
    expect(articleUpsertInput.safeParse({ ...valid, categorySlug: '' }).success).toBe(true);
  });
});

describe('isHttpsLink', () => {
  it('needs https and a host', () => {
    expect(isHttpsLink('https://a.example')).toBe(true);
    expect(isHttpsLink('https://?x')).toBe(false);
    expect(isHttpsLink('HTTPS://a.example')).toBe(false);
  });
});

describe('newsCategoryUpsertInput', () => {
  it('defaults sortOrder to 0 and caps the name', () => {
    expect(newsCategoryUpsertInput.parse({ slug: 'tips', name: '攻略' }).sortOrder).toBe(0);
    expect(
      newsCategoryUpsertInput.safeParse({ slug: 'tips', name: '名'.repeat(121) }).success,
    ).toBe(false);
  });
});

describe('newsListInput', () => {
  it('accepts no input and bounds limit and cursor', () => {
    expect(newsListInput.safeParse(undefined).success).toBe(true);
    expect(newsListInput.safeParse({ limit: NEWS_LIST_LIMIT_MAX }).success).toBe(true);
    expect(newsListInput.safeParse({ limit: NEWS_LIST_LIMIT_MAX + 1 }).success).toBe(false);
    expect(newsListInput.safeParse({ limit: 0 }).success).toBe(false);
    expect(newsListInput.safeParse({ cursor: 'a'.repeat(NEWS_CURSOR_MAX + 1) }).success).toBe(
      false,
    );
  });
});

describe('articleUpdateInput', () => {
  it('accepts the slug alone and leaves every other field undefined', () => {
    expect(articleUpdateInput.parse({ slug: 'pack-review' })).toEqual({ slug: 'pack-review' });
  });

  it('accepts null on the nullable fields only', () => {
    expect(
      articleUpdateInput.parse({
        slug: 'pack-review',
        coverUrl: null,
        categorySlug: null,
        sourceUrl: null,
      }),
    ).toEqual({ slug: 'pack-review', coverUrl: null, categorySlug: null, sourceUrl: null });
    for (const field of ['title', 'summary', 'body', 'status']) {
      expect(articleUpdateInput.safeParse({ slug: 'pack-review', [field]: null }).success).toBe(
        false,
      );
    }
  });

  it('keeps the create rules for values that are present', () => {
    expect(
      articleUpdateInput.safeParse({ slug: 'pack-review', sourceUrl: 'http://x.example' }).success,
    ).toBe(false);
    expect(articleUpdateInput.safeParse({ slug: 'pack-review', title: ' ' }).success).toBe(false);
    expect(articleUpdateInput.safeParse({ slug: 'pack-review', newSlug: 'other' }).success).toBe(
      false,
    );
  });
});

describe('newsCategoryUpdateInput', () => {
  it('does not default sortOrder, so an omitted sortOrder stays stored', () => {
    expect(newsCategoryUpdateInput.parse({ slug: 'tips', name: '攻略' })).toEqual({
      slug: 'tips',
      name: '攻略',
    });
    expect(newsCategoryUpdateInput.parse({ slug: 'tips' })).toEqual({ slug: 'tips' });
    expect(newsCategoryUpdateInput.safeParse({ slug: 'tips', sortOrder: null }).success).toBe(
      false,
    );
  });
});

describe('review 6388286915 non-blocking', () => {
  it('rejects a backslash in sourceUrl', () => {
    expect(isHttpsLink('https://a.example/x')).toBe(true);
    expect(isHttpsLink('https://a.example\\evil')).toBe(false);
    expect(
      articleUpsertInput.safeParse({ ...valid, sourceUrl: 'https://a.example\\evil' }).success,
    ).toBe(false);
  });

  it('rejects unknown keys on news.list', () => {
    expect(newsListInput.safeParse({ limit: 5 }).success).toBe(true);
    expect(newsListInput.safeParse({ limit: 5, extra: 1 }).success).toBe(false);
  });

  it('accepts the direction key that tRPC infinite queries send', () => {
    for (const schema of [newsListInput, adminNewsListInput]) {
      expect(schema.safeParse({ limit: 5, direction: 'forward' }).success).toBe(true);
      expect(schema.safeParse({ limit: 5, direction: 'sideways' }).success).toBe(false);
    }
  });
});
