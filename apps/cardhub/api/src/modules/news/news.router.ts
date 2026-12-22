import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { TRPCError } from '@trpc/server';
import {
  APP_ERROR_CODES,
  NEWS_LIST_LIMIT_DEFAULT,
  adminNewsListInput,
  articleSlugInput,
  articleUpdateInput,
  articleUpsertInput,
  newsCategorySlugInput,
  newsCategoryUpdateInput,
  newsCategoryUpsertInput,
  newsListInput,
  type ArticleUpdateInput,
  type ArticleUpsertInput,
} from '@repo/shared';
import { writeContentDelete } from '../audit/content-delete';
import { PrismaService } from '../prisma/prisma.service';
import { isActiveAdmin } from '../../trpc/active-admin';
import { TrpcBase } from '../../trpc/trpc-base';
import { decodeNewsCursor, encodeNewsCursor, type NewsCursorPoint } from './news-cursor';

const categorySelect = { slug: true, name: true } as const;

const articleListSelect = {
  id: true,
  slug: true,
  title: true,
  summary: true,
  coverUrl: true,
  status: true,
  publishedAt: true,
  sourceUrl: true,
  createdAt: true,
  updatedAt: true,
  category: { select: categorySelect },
} as const satisfies Prisma.ArticleSelect;

const articleDetailSelect = {
  ...articleListSelect,
  body: true,
} as const satisfies Prisma.ArticleSelect;

type ArticleListRow = Prisma.ArticleGetPayload<{ select: typeof articleListSelect }>;
type ArticleDetailRow = Prisma.ArticleGetPayload<{ select: typeof articleDetailSelect }>;

const newsCategoryRowSelect = {
  id: true,
  slug: true,
  name: true,
  sortOrder: true,
  _count: { select: { articles: true } },
} as const satisfies Prisma.NewsCategorySelect;

type NewsCategoryRow = Prisma.NewsCategoryGetPayload<{ select: typeof newsCategoryRowSelect }>;

function notFound(message: string, code?: 'NEWS_CATEGORY_NOT_FOUND'): TRPCError {
  return new TRPCError({
    code: 'NOT_FOUND',
    message,
    cause: { appCode: APP_ERROR_CODES.NOT_FOUND, ...(code ? { code } : {}) },
  });
}

function badCursor(): TRPCError {
  return new TRPCError({
    code: 'BAD_REQUEST',
    message: 'invalid_format',
    cause: { appCode: APP_ERROR_CODES.VALIDATION },
  });
}

function slugTaken(): TRPCError {
  return new TRPCError({
    code: 'CONFLICT',
    message: 'SLUG_TAKEN',
    cause: { appCode: APP_ERROR_CODES.CONFLICT, code: 'SLUG_TAKEN' },
  });
}

function prismaCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

function emptyToNull(value: string | undefined): string | null {
  return value === undefined || value === '' ? null : value;
}

function formatListItem(row: ArticleListRow) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    coverUrl: row.coverUrl,
    status: row.status,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    sourceUrl: row.sourceUrl,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    category: row.category ? { slug: row.category.slug, name: row.category.name } : null,
  };
}

function formatArticle(row: ArticleDetailRow) {
  return { ...formatListItem(row), body: row.body };
}

function formatCategory(row: NewsCategoryRow) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    sortOrder: row.sortOrder,
    articleCount: row._count.articles,
  };
}

/** Published rows strictly after the cursor in publishedAt desc, id desc order. */
function beforeCursor(point: NewsCursorPoint): Prisma.ArticleWhereInput {
  return {
    OR: [{ publishedAt: { lt: point.at } }, { publishedAt: point.at, id: { lt: point.id } }],
  };
}

/** Rows strictly after the cursor in updatedAt desc, id desc order (admin list). */
function beforeUpdatedCursor(point: NewsCursorPoint): Prisma.ArticleWhereInput {
  return {
    OR: [{ updatedAt: { lt: point.at } }, { updatedAt: point.at, id: { lt: point.id } }],
  };
}

function readCursor(cursor: string | undefined): NewsCursorPoint | undefined {
  if (cursor === undefined) return undefined;
  const decoded = decodeNewsCursor(cursor);
  if (!decoded) throw badCursor();
  return decoded;
}

function formatPublicCategory(row: { slug: string; name: string; sortOrder: number }) {
  return { slug: row.slug, name: row.name, sortOrder: row.sortOrder };
}

/**
 * First publish stamps publishedAt. Later edits keep it, including a move
 * back to DRAFT and a second publish, so links and feeds keep their date.
 */
export function nextPublishedAt({
  stored,
  status,
  now,
}: {
  stored: Date | null;
  status: ArticleUpsertInput['status'];
  now: Date;
}): Date | null {
  if (stored) return stored;
  return status === 'PUBLISHED' ? now : null;
}

@Injectable()
export class NewsRouter {
  constructor(
    private readonly t: TrpcBase,
    private readonly prisma: PrismaService,
  ) {}

  build() {
    const t = this.t;
    const prisma = this.prisma;

    return t.router({
      list: t.procedure.input(newsListInput).query(async ({ input }) => {
        const limit = input?.limit ?? NEWS_LIST_LIMIT_DEFAULT;
        const point = readCursor(input?.cursor);
        const filters: Prisma.ArticleWhereInput[] = [
          { status: 'PUBLISHED', publishedAt: { not: null } },
        ];
        if (input?.categorySlug) filters.push({ category: { slug: input.categorySlug } });
        if (point) filters.push(beforeCursor(point));
        const rows = await prisma.article.findMany({
          where: { AND: filters },
          orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
          select: articleListSelect,
          take: limit + 1,
        });
        const hasMore = rows.length > limit;
        const page = hasMore ? rows.slice(0, limit) : rows;
        const last = page[page.length - 1];
        return {
          items: page.map(formatListItem),
          nextCursor:
            hasMore && last?.publishedAt
              ? encodeNewsCursor({ at: last.publishedAt, id: last.id })
              : null,
        };
      }),

      // ctx.user.role and bannedAt are read from the users row on every request
      // (trpc/context.ts), so a demoted or banned admin loses draft preview on
      // the next call. Same rule as #362 isActiveAdmin; switch to it once #362
      // is merged into this branch.
      bySlug: t.procedure.input(articleSlugInput).query(async ({ ctx, input }) => {
        const canPreview = isActiveAdmin(ctx.user);
        const row = await prisma.article.findFirst({
          where: canPreview ? { slug: input.slug } : { slug: input.slug, status: 'PUBLISHED' },
          select: articleDetailSelect,
        });
        if (!row) throw notFound('文章不存在');
        return formatArticle(row);
      }),

      categories: t.router({
        list: t.procedure.query(async () => {
          const rows = await prisma.newsCategory.findMany({
            orderBy: [{ sortOrder: 'asc' }, { slug: 'asc' }],
            select: { slug: true, name: true, sortOrder: true },
          });
          return rows.map(formatPublicCategory);
        }),
      }),
    });
  }

  buildAdmin() {
    const t = this.t;
    const prisma = this.prisma;

    const categoryIdFor = async (slug: string | undefined): Promise<string | null> => {
      if (slug === undefined || slug === '') return null;
      const category = await prisma.newsCategory.findUnique({
        where: { slug },
        select: { id: true },
      });
      if (!category) throw notFound('资讯栏目不存在', 'NEWS_CATEGORY_NOT_FOUND');
      return category.id;
    };

    /** Prisma leaves an undefined value unchanged, so omitted fields are not written. */
    const patchFields = (input: ArticleUpdateInput, categoryId: string | null | undefined) => ({
      title: input.title,
      summary: input.summary,
      body: input.body,
      coverUrl: input.coverUrl === undefined ? undefined : emptyToNull(input.coverUrl ?? ''),
      categoryId,
      sourceUrl: input.sourceUrl === undefined ? undefined : emptyToNull(input.sourceUrl ?? ''),
    });

    const contentFields = (input: ArticleUpsertInput, categoryId: string | null) => ({
      title: input.title,
      summary: input.summary,
      body: input.body,
      coverUrl: emptyToNull(input.coverUrl),
      categoryId,
      status: input.status,
      sourceUrl: emptyToNull(input.sourceUrl),
    });

    return t.router({
      // Drafts included, newest edit first (CH-214 §9-1).
      list: t.adminProcedure.input(adminNewsListInput).query(async ({ input }) => {
        const limit = input?.limit ?? NEWS_LIST_LIMIT_DEFAULT;
        const point = readCursor(input?.cursor);
        const filters: Prisma.ArticleWhereInput[] = [];
        if (input?.status) filters.push({ status: input.status });
        if (point) filters.push(beforeUpdatedCursor(point));
        const rows = await prisma.article.findMany({
          where: { AND: filters },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
          select: articleListSelect,
          take: limit + 1,
        });
        const hasMore = rows.length > limit;
        const page = hasMore ? rows.slice(0, limit) : rows;
        const last = page[page.length - 1];
        return {
          items: page.map(formatListItem),
          nextCursor:
            hasMore && last ? encodeNewsCursor({ at: last.updatedAt, id: last.id }) : null,
        };
      }),

      create: t.adminProcedure.input(articleUpsertInput).mutation(async ({ ctx, input }) => {
        if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
        const categoryId = await categoryIdFor(input.categorySlug);
        try {
          const row = await prisma.article.create({
            data: {
              slug: input.slug,
              ...contentFields(input, categoryId),
              publishedAt: nextPublishedAt({ stored: null, status: input.status, now: new Date() }),
              authorId: ctx.user.sub,
            },
            select: articleDetailSelect,
          });
          return formatArticle(row);
        } catch (error) {
          if (prismaCode(error) === 'P2002') throw slugTaken();
          throw error;
        }
      }),

      // The slug names the article and cannot change: there is no field for a
      // new one, and the strict input rejects unknown keys.
      update: t.adminProcedure.input(articleUpdateInput).mutation(async ({ input }) => {
        // Omitted fields stay as stored; null or '' clears a nullable field.
        const categoryId =
          input.categorySlug === undefined
            ? undefined
            : await categoryIdFor(input.categorySlug ?? '');
        // Only the fields in the request are written. Nothing is read first and
        // written back, so a concurrent update (for example an unpublish) is
        // never overwritten by a value this request did not send.
        const row = await prisma.$transaction(async (tx) => {
          const updated = await tx.article.updateMany({
            where: { slug: input.slug },
            data: { ...patchFields(input, categoryId), status: input.status },
          });
          if (updated.count === 0) throw notFound('文章不存在');
          // First publish only: the stamp lands only while publishedAt is still
          // NULL, so a republish, or two racing publishes, keep the first value.
          if (input.status === 'PUBLISHED') {
            await tx.article.updateMany({
              where: { slug: input.slug, publishedAt: null },
              data: { publishedAt: new Date() },
            });
          }
          return tx.article.findUnique({
            where: { slug: input.slug },
            select: articleDetailSelect,
          });
        });
        if (!row) throw notFound('文章不存在');
        return formatArticle(row);
      }),

      delete: t.adminProcedure.input(articleSlugInput).mutation(async ({ ctx, input }) => {
        if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
        const actor = ctx.user;
        const existing = await prisma.article.findUnique({
          where: { slug: input.slug },
          select: { id: true, title: true },
        });
        if (!existing) throw notFound('文章不存在');
        await prisma.$transaction(async (tx) => {
          await tx.article.delete({ where: { id: existing.id } });
          await writeContentDelete(tx, {
            actorId: actor.sub,
            actorUsername: actor.username,
            targetType: 'ARTICLE',
            targetId: existing.id,
            targetLabel: existing.title,
            targetUserId: null,
            reason: null,
          });
        });
        return { ok: true as const, slug: input.slug };
      }),
    });
  }

  buildAdminCategories() {
    const t = this.t;
    const prisma = this.prisma;

    return t.router({
      // Same order as news.categories.list, plus the id and articleCount.
      list: t.adminProcedure.query(async () => {
        const rows = await prisma.newsCategory.findMany({
          orderBy: [{ sortOrder: 'asc' }, { slug: 'asc' }],
          select: newsCategoryRowSelect,
        });
        return rows.map(formatCategory);
      }),

      create: t.adminProcedure.input(newsCategoryUpsertInput).mutation(async ({ input }) => {
        try {
          const row = await prisma.newsCategory.create({
            data: { slug: input.slug, name: input.name, sortOrder: input.sortOrder },
            select: newsCategoryRowSelect,
          });
          return formatCategory(row);
        } catch (error) {
          if (prismaCode(error) === 'P2002') throw slugTaken();
          throw error;
        }
      }),

      // Partial: an omitted name or sortOrder is undefined and stays as stored.
      update: t.adminProcedure.input(newsCategoryUpdateInput).mutation(async ({ input }) => {
        try {
          const row = await prisma.newsCategory.update({
            where: { slug: input.slug },
            data: { name: input.name, sortOrder: input.sortOrder },
            select: newsCategoryRowSelect,
          });
          return formatCategory(row);
        } catch (error) {
          if (prismaCode(error) === 'P2025') {
            throw notFound('资讯栏目不存在', 'NEWS_CATEGORY_NOT_FOUND');
          }
          throw error;
        }
      }),

      // One statement: the row goes only if no article points at it, so an
      // article added between a count and the delete cannot lose its category.
      delete: t.adminProcedure.input(newsCategorySlugInput).mutation(async ({ input }) => {
        const deleted = await prisma.newsCategory.deleteMany({
          where: { slug: input.slug, articles: { none: {} } },
        });
        if (deleted.count === 1) return { ok: true as const, slug: input.slug };
        const existing = await prisma.newsCategory.findUnique({
          where: { slug: input.slug },
          select: { _count: { select: { articles: true } } },
        });
        if (!existing) throw notFound('资讯栏目不存在', 'NEWS_CATEGORY_NOT_FOUND');
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'NEWS_CATEGORY_HAS_ARTICLES',
          cause: { appCode: APP_ERROR_CODES.CONFLICT, code: 'NEWS_CATEGORY_HAS_ARTICLES' },
        });
      }),
    });
  }
}
