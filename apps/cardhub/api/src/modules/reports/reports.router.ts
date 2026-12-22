import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { TRPCError } from '@trpc/server';
import {
  reportCreateInput,
  reportListInput,
  reportResolveInput,
  t as translate,
} from '@repo/shared';
import { TrpcBase } from '../../trpc/trpc-base';
import { isActiveAdmin } from '../../trpc/active-admin';
import { PrismaService } from '../prisma/prisma.service';
import { ContentSecurityService } from '../content-security/content-security.service';
import { writeReportResolve } from '../audit/content-delete';
import { notifyAfterCommit, notifyModeration } from '../notifications/notify';
import { readTargetSnapshot } from '../notifications/target-snapshot';
import {
  isReportQuotaLockTimeout,
  lockReportQuota,
  REPORT_QUOTA_LOCK_RETRY_AFTER_SECONDS,
  REPORT_DAILY_LIMIT,
  REPORT_QUOTA_WINDOW_MS,
  reportQuotaCause,
  reportQuotaRetryAfterSeconds,
} from './report-quota';

type ReportWithReporter = Prisma.ReportGetPayload<{
  include: {
    reporter: { select: { id: true; username: true } };
    resolver: { select: { id: true; username: true } };
  };
}>;

type AdminRequester = { id: string; role: string; bannedAt: Date | null } | null;

async function assertReportTargetExists(
  prisma: Prisma.TransactionClient,
  targetType: 'LISTING' | 'TOPIC' | 'REPLY' | 'COMMENT',
  targetId: string,
) {
  switch (targetType) {
    case 'LISTING': {
      const listing = await prisma.listing.findUnique({
        where: { id: targetId },
        select: { id: true },
      });
      if (!listing) {
        throw new TRPCError({ code: 'NOT_FOUND', message: '举报目标不存在或已被删除' });
      }
      return;
    }
    case 'TOPIC': {
      const topic = await prisma.topic.findUnique({
        where: { id: targetId },
        select: { id: true },
      });
      if (!topic) {
        throw new TRPCError({ code: 'NOT_FOUND', message: '举报目标不存在或已被删除' });
      }
      return;
    }
    case 'REPLY': {
      const reply = await prisma.reply.findUnique({
        where: { id: targetId },
        select: { id: true },
      });
      if (!reply) {
        throw new TRPCError({ code: 'NOT_FOUND', message: '举报目标不存在或已被删除' });
      }
      return;
    }
    case 'COMMENT': {
      const comment = await prisma.comment.findUnique({
        where: { id: targetId },
        select: { id: true },
      });
      if (!comment) {
        throw new TRPCError({ code: 'NOT_FOUND', message: '举报目标不存在或已被删除' });
      }
    }
  }
}

async function getAdminRequester(prisma: PrismaService, userId: string): Promise<AdminRequester> {
  return prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, bannedAt: true },
  });
}

function assertAdmin(requester: AdminRequester, message: string) {
  if (!isActiveAdmin(requester)) {
    throw new TRPCError({ code: 'FORBIDDEN', message });
  }
}

async function removeReportedTarget(
  tx: Prisma.TransactionClient,
  targetType: 'LISTING' | 'TOPIC' | 'REPLY' | 'COMMENT',
  targetId: string,
): Promise<void> {
  switch (targetType) {
    case 'LISTING':
      await tx.listing.update({ where: { id: targetId }, data: { status: 'CLOSED' } });
      return;
    case 'TOPIC':
      await tx.topic.delete({ where: { id: targetId } });
      return;
    case 'REPLY':
      await tx.reply.delete({ where: { id: targetId } });
      return;
    case 'COMMENT':
      await tx.comment.delete({ where: { id: targetId } });
      return;
  }
}

@Injectable()
export class ReportsRouter {
  constructor(
    private readonly t: TrpcBase,
    private readonly prisma: PrismaService,
    private readonly contentSecurity: ContentSecurityService,
  ) {}

  /** `now` is injectable so tests can pin the quota window edges (CH-229). */
  build({ now = Date.now }: { now?: () => number } = {}) {
    const t = this.t;
    // Per-user quota after auth, before input validation (CH-227).
    const reportCreateProcedure = t.activeUserProcedure.use(t.userRateLimit('reportCreate'));
    const prisma = this.prisma;
    const contentSecurity = this.contentSecurity;

    return t.router({
      create: reportCreateProcedure.input(reportCreateInput).mutation(async ({ ctx, input }) => {
        if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
        // Per-user per-day quota is enforced at the procedure level so
        // express-rate-limit doesn't have to sniff the bearer token; 10
        // is generous enough for legitimate moderation reports while
        // still curbing report-flood griefing.
        const reporterId = ctx.user.sub;
        const decision = await contentSecurity.evaluateWrite({
          actorId: reporterId,
          scene: 4,
          texts: [input.reason],
          targetType: 'REPORT',
        });
        // CH-230: count and insert as one step per account. The advisory lock
        // makes a second report from the same account wait until this one
        // commits, so it counts the row this one wrote. Other accounts do not
        // wait. No table lock and no Serializable retry.
        const created = await prisma
          .$transaction(async (tx) => {
            await lockReportQuota(tx, reporterId);
            // Read the clock after the wait, so the window and Retry-After start now.
            const at = now();
            const inWindow = {
              reporterId,
              createdAt: { gte: new Date(at - REPORT_QUOTA_WINDOW_MS) },
            };
            const recent = await tx.report.count({ where: inWindow });
            if (recent >= REPORT_DAILY_LIMIT) {
              // Only on the rejected path, read under the same lock: when the
              // oldest one leaves the window (CH-229).
              const oldest = await tx.report.findFirst({
                where: inWindow,
                orderBy: { createdAt: 'asc' },
                select: { createdAt: true },
              });
              // Gone between the two reads (deleted with its account): wait a full window.
              const seconds = oldest
                ? reportQuotaRetryAfterSeconds({ oldestCreatedAt: oldest.createdAt, now: at })
                : REPORT_QUOTA_WINDOW_MS / 1000;
              throw new TRPCError({
                code: 'TOO_MANY_REQUESTS',
                message: '今日举报次数已达上限，请明天再试',
                cause: reportQuotaCause({ retryAfterSeconds: seconds }),
              });
            }
            await assertReportTargetExists(tx, input.targetType, input.targetId);
            return tx.report.create({
              data: {
                reporterId,
                targetType: input.targetType,
                targetId: input.targetId,
                reason: input.reason,
                safetyStatus: decision.safetyStatus,
              },
            });
          })
          .catch((error: unknown) => {
            // CH-231: another request held this account's quota lock past 3s.
            // The transaction rolled back, so nothing was written or counted.
            // Same generic 429 copy as the user layer; the client retries in 1s.
            if (!isReportQuotaLockTimeout(error)) throw error;
            ctx.req.log?.warn({ layer: 'reportQuota' }, 'report quota lock wait timed out');
            throw new TRPCError({
              code: 'TOO_MANY_REQUESTS',
              message: translate('zh-CN', 'error.app.TOO_MANY_REQUESTS'),
              cause: reportQuotaCause({ retryAfterSeconds: REPORT_QUOTA_LOCK_RETRY_AFTER_SECONDS }),
            });
          });
        await contentSecurity.finalizeWrite({
          decision,
          actorId: reporterId,
          targetType: 'REPORT',
          targetId: created.id,
          scene: 4,
          currentStatus: created.safetyStatus,
        });
        return {
          id: created.id,
          createdAt: created.createdAt.toISOString(),
        };
      }),

      list: t.authedProcedure.input(reportListInput).query(async ({ ctx, input }) => {
        if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
        // Re-fetch the role rather than trusting it from ctx — admin
        // demotion should take effect immediately on the next call.
        const requester = await getAdminRequester(prisma, ctx.user.sub);
        assertAdmin(requester, '仅管理员可查看举报队列');
        const items = await prisma.report.findMany({
          where: { ...(input.status ? { status: input.status } : {}) },
          take: input.limit + 1,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
          include: {
            reporter: { select: { id: true, username: true } },
            resolver: { select: { id: true, username: true } },
          },
        });
        const hasMore = items.length > input.limit;
        const sliced = hasMore ? items.slice(0, input.limit) : items;

        const listingIds = sliced.filter((r) => r.targetType === 'LISTING').map((r) => r.targetId);
        const topicIds = sliced.filter((r) => r.targetType === 'TOPIC').map((r) => r.targetId);
        const replyIds = sliced.filter((r) => r.targetType === 'REPLY').map((r) => r.targetId);
        const commentIds = sliced.filter((r) => r.targetType === 'COMMENT').map((r) => r.targetId);

        const [listings, topics, replies, comments] = await Promise.all([
          listingIds.length > 0
            ? prisma.listing.findMany({
                where: { id: { in: listingIds } },
                select: {
                  id: true,
                  cardSlug: true,
                  status: true,
                  user: { select: { username: true } },
                },
              })
            : Promise.resolve([]),
          topicIds.length > 0
            ? prisma.topic.findMany({
                where: { id: { in: topicIds } },
                select: {
                  id: true,
                  slug: true,
                  title: true,
                  user: { select: { username: true } },
                },
              })
            : Promise.resolve([]),
          replyIds.length > 0
            ? prisma.reply.findMany({
                where: { id: { in: replyIds } },
                select: {
                  id: true,
                  body: true,
                  user: { select: { username: true } },
                  topic: { select: { slug: true, title: true } },
                },
              })
            : Promise.resolve([]),
          commentIds.length > 0
            ? prisma.comment.findMany({
                where: { id: { in: commentIds } },
                select: {
                  id: true,
                  content: true,
                  user: { select: { username: true } },
                  card: { select: { slug: true, name: true } },
                  series: { select: { slug: true, title: true } },
                },
              })
            : Promise.resolve([]),
        ]);

        const listingCardSlugs = Array.from(new Set(listings.map((listing) => listing.cardSlug)));
        const cards =
          listingCardSlugs.length > 0
            ? await prisma.card.findMany({
                where: { slug: { in: listingCardSlugs } },
                select: { slug: true, name: true },
              })
            : [];

        const cardNameBySlug = new Map(cards.map((card) => [card.slug, card.name]));

        const listingMap = new Map(
          listings.map((listing) => [
            listing.id,
            {
              cardSlug: listing.cardSlug,
              cardName: cardNameBySlug.get(listing.cardSlug),
              status: listing.status,
              sellerUsername: listing.user?.username ?? null,
            },
          ]),
        );
        const topicMap = new Map(
          topics.map((topic) => [
            topic.id,
            {
              slug: topic.slug,
              title: topic.title,
              authorUsername: topic.user?.username ?? null,
            },
          ]),
        );
        const replyMap = new Map(
          replies.map((reply) => [
            reply.id,
            {
              topicSlug: reply.topic.slug,
              topicTitle: reply.topic.title,
              authorUsername: reply.user?.username ?? null,
              excerpt: reply.body.slice(0, 160),
            },
          ]),
        );
        const commentMap = new Map(
          comments.map((comment) => [
            comment.id,
            {
              cardSlug: comment.card?.slug ?? null,
              cardName: comment.card?.name ?? null,
              seriesSlug: comment.series?.slug ?? null,
              seriesTitle: comment.series?.title ?? null,
              authorUsername: comment.user?.username ?? null,
              excerpt: comment.content.slice(0, 160),
            },
          ]),
        );

        return {
          items: sliced.map((r: ReportWithReporter) => ({
            id: r.id,
            targetType: r.targetType,
            targetId: r.targetId,
            reason: r.reason,
            status: r.status,
            createdAt: r.createdAt.toISOString(),
            resolvedAt: r.resolvedAt?.toISOString() ?? null,
            resolver: r.resolver,
            resolution: r.resolution,
            reporter: r.reporter,
            target:
              r.targetType === 'LISTING'
                ? (listingMap.get(r.targetId) ?? null)
                : r.targetType === 'TOPIC'
                  ? (topicMap.get(r.targetId) ?? null)
                  : r.targetType === 'REPLY'
                    ? (replyMap.get(r.targetId) ?? null)
                    : (commentMap.get(r.targetId) ?? null),
          })),
          nextCursor: hasMore ? sliced[sliced.length - 1]!.id : null,
        };
      }),

      resolve: t.authedProcedure.input(reportResolveInput).mutation(async ({ ctx, input }) => {
        if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
        const requester = await getAdminRequester(prisma, ctx.user.sub);
        assertAdmin(requester, '仅管理员可处理举报');

        const resolution = input.resolution?.trim() || null;
        const actor = ctx.user;

        const notice = await prisma.$transaction(async (tx) => {
          const report = await tx.report.findUnique({
            where: { id: input.id },
            select: {
              id: true,
              status: true,
              targetType: true,
              targetId: true,
            },
          });
          if (!report) {
            throw new TRPCError({ code: 'NOT_FOUND', message: '举报记录不存在' });
          }

          if (report.status === 'RESOLVED') {
            return null;
          }

          const snapshot = await readTargetSnapshot(tx, report.targetType, report.targetId);

          if (input.action === 'MARK_RESOLVED') {
            await tx.report.update({
              where: { id: input.id },
              data: {
                status: 'RESOLVED',
                resolvedAt: new Date(),
                resolvedById: requester!.id,
                resolution,
              },
            });
          } else {
            if (!snapshot.found) {
              throw new TRPCError({ code: 'NOT_FOUND', message: '举报目标不存在或已被删除' });
            }
            await removeReportedTarget(tx, report.targetType, report.targetId);
            await tx.report.updateMany({
              where: {
                targetType: report.targetType,
                targetId: report.targetId,
                status: 'PENDING',
              },
              data: {
                status: 'RESOLVED',
                resolvedAt: new Date(),
                resolvedById: requester!.id,
                resolution,
              },
            });
          }

          await writeReportResolve(tx, {
            actorId: actor.sub,
            actorUsername: actor.username,
            targetId: report.id,
            targetLabel: report.targetType,
            targetUserId: snapshot.userId,
            reason: resolution,
          });
          return {
            authorId: snapshot.userId,
            moderatorId: actor.sub,
            action: input.action,
            targetType: report.targetType,
            targetId: report.targetId,
            excerpt: snapshot.excerpt,
            href: snapshot.href,
          };
        });
        if (notice) {
          await notifyAfterCommit(() => notifyModeration(prisma, notice));
        }

        return { ok: true };
      }),
    });
  }
}
