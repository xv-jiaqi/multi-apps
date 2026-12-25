import { Injectable } from '@nestjs/common';
import { TRPCError } from '@trpc/server';
import { Prisma } from '@prisma/client';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import { z } from 'zod';
import {
  forumRepliesListInput,
  markdownToPlainText,
  optionalDeleteReason,
  replyCreateInput,
  topicSlug,
  topicBySlugInput,
  topicCreateInput,
  topicListInput,
  topicSetPinnedInput,
  topicUpdateInput,
  type ContentSurface,
} from '@repo/shared';
import { aroundPageSkip } from '../../common/around-page';
import { normalizeDeleteReason, writeContentDelete } from '../audit/content-delete';
import { forumReplyHref, forumTopicHref } from '../notifications/href';
import { notificationExcerpt } from '../notifications/plan';
import { contentMayNotify, notifyAfterCommit, notifyContent } from '../notifications/notify';
import { TrpcBase } from '../../trpc/trpc-base';
import { isActiveAdmin } from '../../trpc/active-admin';
import { PrismaService } from '../prisma/prisma.service';
import { ContentSecurityService } from '../content-security/content-security.service';
import {
  authorSafetyStatus,
  blockedSafetyStatus,
  contentPublicForNotify,
  mergeSafetyStatus,
  resolveSafetyView,
  countVisibleReplies,
  publicSafetyWhere,
  replyListSafetyWhere,
  resolveContentSurface,
  toSafetyStatusDto,
  type ContentSafetyStatusName,
} from '../content-security/visibility';

/**
 * CH-266 §8-3: both NOT_FOUND exits of bySlug (missing slug, and a topic the
 * viewer may not see, including someone else's blocked topic) throw from this
 * one place, so even a development stack trace names the same line.
 */
function throwTopicNotFound(): never {
  throw new TRPCError({ code: 'NOT_FOUND', message: '话题不存在' });
}

export type BlockedReason = 'text' | 'image' | 'text_and_image' | null;

/**
 * CH-266 §8-1: the reason is the distinct `kind` of the target's risky check
 * rows. Call only after the row was already judged blocked for this viewer.
 */
async function loadBlockedReasons(
  prisma: PrismaService,
  targetType: 'TOPIC' | 'REPLY',
  targetIds: string[],
): Promise<Map<string, BlockedReason>> {
  const reasons = new Map<string, BlockedReason>();
  if (targetIds.length === 0) return reasons;
  const checks = await prisma.contentSafetyCheck.findMany({
    where: { targetType, targetId: { in: targetIds }, result: 'risky' },
    select: { targetId: true, kind: true },
    distinct: ['targetId', 'kind'],
  });
  const kinds = new Map<string, Set<string>>();
  for (const check of checks) {
    if (!check.targetId) continue;
    const set = kinds.get(check.targetId) ?? new Set<string>();
    set.add(check.kind);
    kinds.set(check.targetId, set);
  }
  for (const id of targetIds) {
    const set = kinds.get(id);
    const text = set?.has('TEXT') ?? false;
    const image = set?.has('IMAGE') ?? false;
    reasons.set(id, text && image ? 'text_and_image' : text ? 'text' : image ? 'image' : null);
  }
  return reasons;
}

// 5-minute window matches plan §M6 + handoff doc. Stored as ms so we can
// reuse it from tests without re-parsing strings.
const EDIT_WINDOW_MS = 5 * 60 * 1000;
const SLUG_RETRY_LIMIT = 5;

/**
 * Create the topic with a fresh `topicSlug()`, retrying on Prisma's P2002
 * unique-constraint violation. The slug does not depend on the title. The
 * random space is 36^10, so a clash within five attempts means the entropy
 * source is broken and the failure should bubble.
 */
async function createTopicWithUniqueSlug(
  prisma: PrismaService,
  data: { title: string; body: string; userId: string; safetyStatus: ContentSafetyStatusName },
) {
  let lastError: unknown;
  for (let attempt = 0; attempt < SLUG_RETRY_LIMIT; attempt += 1) {
    const slug = topicSlug();
    try {
      return await prisma.topic.create({
        data: {
          slug,
          title: data.title,
          body: data.body,
          userId: data.userId,
          safetyStatus: data.safetyStatus,
        },
        include: { user: { select: { id: true, username: true } } },
      });
    } catch (err) {
      if (err instanceof PrismaClientKnownRequestError && err.code === 'P2002') {
        lastError = err;
        continue;
      }
      throw err;
    }
  }
  throw lastError ?? new Error('failed to allocate unique topic slug');
}

export interface TopicAuthor {
  id: string;
  username: string;
}

type TopicSummaryPayload = Prisma.TopicGetPayload<{
  include: {
    user: { select: { id: true; username: true } };
    _count: { select: { replies: true } };
  };
}>;

type ReplyWithAuthor = Prisma.ReplyGetPayload<{
  include: { user: { select: { id: true; username: true } } };
}>;

function mapTopicListItem(topic: TopicSummaryPayload) {
  return {
    id: topic.id,
    slug: topic.slug,
    title: topic.title,
    excerpt: markdownToPlainText(topic.body, 120),
    pinned: topic.pinned,
    editedAt: topic.editedAt?.toISOString() ?? null,
    createdAt: topic.createdAt.toISOString(),
    updatedAt: topic.updatedAt.toISOString(),
    author: topic.user,
    replyCount: topic._count?.replies ?? 0,
    safetyStatus: toSafetyStatusDto(topic.safetyStatus),
  };
}

/**
 * The author's own RISKY topic. Built field by field (no spread of the
 * normal mapper) so a new text field can never leak by default: every
 * field of the existing detail shape is present, text fields are '' and
 * the status is 'blocked'.
 */
function mapBlockedTopicDetail(topic: TopicSummaryPayload) {
  return {
    id: topic.id,
    slug: topic.slug,
    title: '',
    excerpt: '',
    pinned: topic.pinned,
    editedAt: topic.editedAt?.toISOString() ?? null,
    createdAt: topic.createdAt.toISOString(),
    updatedAt: topic.updatedAt.toISOString(),
    author: topic.user,
    replyCount: 0,
    safetyStatus: blockedSafetyStatus(),
    body: '',
  };
}

/**
 * CH-266 §8: reply DTOs for a list page. The viewer's own RISKY reply (only
 * reachable on web, see replyListSafetyWhere) becomes a placeholder:
 * `safetyStatus: 'blocked'`, `body: ''`, plus `blockedReason`. Every other
 * row keeps exactly the previous shape.
 */
async function mapReplyItems(
  prisma: PrismaService,
  rows: ReplyWithAuthor[],
  args: { surface: ContentSurface; viewerId?: string | null },
) {
  const viewerId = args.viewerId ?? undefined;
  const isOwnBlocked = (r: ReplyWithAuthor) =>
    args.surface === 'web' &&
    typeof viewerId === 'string' &&
    viewerId.length > 0 &&
    r.userId === viewerId &&
    r.safetyStatus === 'RISKY';
  const blockedIds = rows.filter(isOwnBlocked).map((r) => r.id);
  const reasons = await loadBlockedReasons(prisma, 'REPLY', blockedIds);
  return rows.map((r) => {
    if (isOwnBlocked(r)) {
      return {
        id: r.id,
        body: '',
        createdAt: r.createdAt.toISOString(),
        author: r.user,
        safetyStatus: blockedSafetyStatus(),
        blockedReason: reasons.get(r.id) ?? null,
      };
    }
    return {
      id: r.id,
      body: r.body,
      createdAt: r.createdAt.toISOString(),
      author: r.user,
      safetyStatus: toSafetyStatusDto(r.safetyStatus),
    };
  });
}

function mapTopicDetail(topic: TopicSummaryPayload) {
  return {
    ...mapTopicListItem(topic),
    body: topic.body,
  };
}

@Injectable()
export class ForumRouter {
  constructor(
    private readonly t: TrpcBase,
    private readonly prisma: PrismaService,
    private readonly contentSecurity: ContentSecurityService,
  ) {}

  build() {
    const t = this.t;
    // Per-user quota after auth, before input validation (CH-227).
    const topicCreateProcedure = t.activeUserProcedure.use(t.userRateLimit('forumTopicCreate'));
    const replyCreateProcedure = t.activeUserProcedure.use(t.userRateLimit('forumReplyCreate'));
    const prisma = this.prisma;
    const contentSecurity = this.contentSecurity;

    const topics = t.router({
      list: t.procedure.input(topicListInput).query(async ({ ctx, input }) => {
        // Cursor pagination keyed on (pinned desc, createdAt desc, id desc)
        // so pinned topics float without the client doing a second sort.
        const surface = resolveContentSurface(input.surface, ctx.surfaceHeader);
        const items = await prisma.topic.findMany({
          where: publicSafetyWhere({ surface, viewerId: ctx.user?.sub }),
          take: input.limit + 1,
          orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
          ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
          include: {
            user: { select: { id: true, username: true } },
            _count: { select: { replies: true } },
          },
        });
        const hasMore = items.length > input.limit;
        const sliced = hasMore ? items.slice(0, input.limit) : items;
        // Batch J item 48: count only the replies this viewer can see in the list.
        const visibleReplies = await countVisibleReplies(
          prisma,
          sliced.map((topic) => topic.id),
          { surface, viewerId: ctx.user?.sub },
        );
        return {
          items: sliced.map((topic) => ({
            ...mapTopicListItem(topic),
            replyCount: visibleReplies.get(topic.id) ?? 0,
          })),
          nextCursor: hasMore ? sliced[sliced.length - 1]!.id : null,
        };
      }),

      bySlug: t.procedure.input(topicBySlugInput).query(async ({ ctx, input }) => {
        const topic = await prisma.topic.findUnique({
          where: { slug: input.slug },
          include: {
            user: { select: { id: true, username: true } },
            _count: { select: { replies: true } },
          },
        });
        const surface = resolveContentSurface(input.surface, ctx.surfaceHeader);
        // CH-266 §8-3: a missing slug and a topic this viewer may not see
        // (someone else's blocked topic included) leave through this single
        // statement, so the responses match byte for byte, dev stacks included.
        if (
          !topic ||
          resolveSafetyView({
            scope: 'public',
            surface,
            status: topic.safetyStatus,
            authorId: topic.userId,
            viewerId: ctx.user?.sub,
          }).kind === 'hidden'
        ) {
          throwTopicNotFound();
        }
        const view = resolveSafetyView({
          scope: 'public',
          surface,
          status: topic.safetyStatus,
          authorId: topic.userId,
          viewerId: ctx.user?.sub,
        });
        // Unreachable after the guard above; keeps the narrowing explicit.
        if (view.kind === 'hidden') throwTopicNotFound();
        const editableUntil = new Date(topic.createdAt.getTime() + EDIT_WINDOW_MS);
        if (view.kind === 'blocked') {
          // The author's own RISKY topic: same shape, status only. Title,
          // excerpt, body and replies are withheld, so no original text
          // leaves the server even for the author.
          // CH-266 §8-3: the reason is looked up only now, after this
          // viewer was judged to be the author of a blocked topic.
          const reasons = await loadBlockedReasons(prisma, 'TOPIC', [topic.id]);
          return {
            ...mapBlockedTopicDetail(topic),
            blockedReason: reasons.get(topic.id) ?? null,
            editableUntil: editableUntil.toISOString(),
            serverNow: new Date().toISOString(),
            replies: [],
            replyNextCursor: null,
          };
        }
        // Inline the first page of replies so /forum/:slug renders in
        // a single roundtrip; further pages stream via replies.list.
        const replySafety = replyListSafetyWhere({ surface, viewerId: ctx.user?.sub });
        const initialReplies = await prisma.reply.findMany({
          where: { topicId: topic.id, AND: [replySafety] },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 21,
          include: { user: { select: { id: true, username: true } } },
        });
        const hasMore = initialReplies.length > 20;
        const sliced = hasMore ? initialReplies.slice(0, 20) : initialReplies;
        const visibleReplies = await countVisibleReplies(prisma, [topic.id], {
          surface,
          viewerId: ctx.user?.sub,
        });
        return {
          ...mapTopicDetail(topic),
          replyCount: visibleReplies.get(topic.id) ?? 0,
          safetyStatus: authorSafetyStatus(view.safetyStatus),
          editableUntil: editableUntil.toISOString(),
          serverNow: new Date().toISOString(),
          replies: await mapReplyItems(prisma, sliced, {
            surface,
            viewerId: ctx.user?.sub,
          }),
          replyNextCursor: hasMore ? sliced[sliced.length - 1]!.id : null,
        };
      }),

      create: topicCreateProcedure.input(topicCreateInput).mutation(async ({ ctx, input }) => {
        if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
        const actorId = ctx.user.sub;
        const decision = await contentSecurity.evaluateWrite({
          actorId,
          scene: 3,
          texts: [input.title, input.body],
          targetType: 'TOPIC',
        });
        const created = await createTopicWithUniqueSlug(prisma, {
          title: input.title,
          body: input.body,
          userId: actorId,
          safetyStatus: decision.safetyStatus,
        });
        const finalStatus = await contentSecurity.finalizeWrite({
          decision,
          actorId,
          targetType: 'TOPIC',
          targetId: created.id,
          scene: 3,
          currentStatus: created.safetyStatus,
        });
        if (contentPublicForNotify(finalStatus) && contentMayNotify(created.body, null, actorId)) {
          await notifyAfterCommit(() =>
            notifyContent(prisma, {
              actorId,
              body: created.body,
              excerpt: notificationExcerpt(created.body),
              targetType: 'TOPIC',
              targetId: created.id,
              href: forumTopicHref(created.slug),
              reply: null,
            }),
          );
        }
        return mapTopicDetail({ ...created, safetyStatus: finalStatus, _count: { replies: 0 } });
      }),

      update: t.activeUserProcedure.input(topicUpdateInput).mutation(async ({ ctx, input }) => {
        if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
        const actorId = ctx.user.sub;
        const existing = await prisma.topic.findUnique({
          where: { id: input.id },
          select: { id: true, userId: true, createdAt: true, safetyStatus: true },
        });
        if (!existing) throw new TRPCError({ code: 'NOT_FOUND', message: '话题不存在' });
        if (existing.userId !== actorId) {
          throw new TRPCError({ code: 'FORBIDDEN', message: '只能编辑自己的话题' });
        }
        if (Date.now() - existing.createdAt.getTime() > EDIT_WINDOW_MS) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: '话题发布超过 5 分钟后无法编辑，可考虑删除后重新发布',
          });
        }
        const decision = await contentSecurity.evaluateWrite({
          actorId,
          scene: 3,
          texts: [input.title, input.body],
          targetType: 'TOPIC',
        });
        const updated = await prisma.topic.update({
          where: { id: input.id },
          data: {
            title: input.title,
            body: input.body,
            editedAt: new Date(),
            safetyStatus: mergeSafetyStatus(existing.safetyStatus, decision.safetyStatus),
          },
          include: {
            user: { select: { id: true, username: true } },
            _count: { select: { replies: true } },
          },
        });
        const finalStatus = await contentSecurity.finalizeWrite({
          decision,
          actorId,
          targetType: 'TOPIC',
          targetId: updated.id,
          scene: 3,
          currentStatus: updated.safetyStatus,
          previousStatus: existing.safetyStatus,
        });
        // A RISKY / REVIEW topic is not public: an edit must not @ anyone.
        if (contentPublicForNotify(finalStatus)) {
          await notifyAfterCommit(() =>
            notifyContent(prisma, {
              actorId,
              body: updated.body,
              excerpt: notificationExcerpt(updated.body),
              targetType: 'TOPIC',
              targetId: updated.id,
              href: forumTopicHref(updated.slug),
              reply: null,
              dedupeMentions: true,
            }),
          );
        }
        const visibleReplies = await countVisibleReplies(prisma, [updated.id], {
          surface: resolveContentSurface(undefined, ctx.surfaceHeader),
          viewerId: ctx.user?.sub,
        });
        return {
          ...mapTopicDetail({ ...updated, safetyStatus: finalStatus }),
          replyCount: visibleReplies.get(updated.id) ?? 0,
        };
      }),

      setPinned: t.authedProcedure.input(topicSetPinnedInput).mutation(async ({ ctx, input }) => {
        if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
        const requester = await prisma.user.findUnique({
          where: { id: ctx.user.sub },
          select: { role: true, bannedAt: true },
        });
        if (!isActiveAdmin(requester)) {
          throw new TRPCError({ code: 'FORBIDDEN', message: '只有管理员可以置顶话题' });
        }
        const topic = await prisma.topic.findUnique({
          where: { id: input.id },
          select: { id: true },
        });
        if (!topic) throw new TRPCError({ code: 'NOT_FOUND', message: '话题不存在' });
        const updated = await prisma.topic.update({
          where: { id: input.id },
          data: { pinned: input.pinned },
          include: {
            user: { select: { id: true, username: true } },
            _count: { select: { replies: true } },
          },
        });
        const visibleReplies = await countVisibleReplies(prisma, [updated.id], {
          surface: resolveContentSurface(undefined, ctx.surfaceHeader),
          viewerId: ctx.user?.sub,
        });
        return { ...mapTopicDetail(updated), replyCount: visibleReplies.get(updated.id) ?? 0 };
      }),

      delete: t.authedProcedure
        .input(z.object({ id: z.string().uuid(), reason: optionalDeleteReason }))
        .mutation(async ({ ctx, input }) => {
          if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
          const actor = ctx.user;
          const topic = await prisma.topic.findUnique({
            where: { id: input.id },
            select: { id: true, userId: true, title: true },
          });
          if (!topic) throw new TRPCError({ code: 'NOT_FOUND', message: '话题不存在' });
          const isSelf = topic.userId === actor.sub;
          if (!isSelf) {
            // Only re-fetch the role when the requester is not the owner —
            // the common case (owner deletes their own topic) avoids the
            // extra round-trip.
            const requester = await prisma.user.findUnique({
              where: { id: actor.sub },
              select: { role: true, bannedAt: true },
            });
            if (!isActiveAdmin(requester)) {
              throw new TRPCError({ code: 'FORBIDDEN', message: '没有删除权限' });
            }
          }
          if (isSelf) {
            await prisma.topic.delete({ where: { id: input.id } });
          } else {
            await prisma.$transaction(async (tx) => {
              await tx.topic.delete({ where: { id: input.id } });
              await writeContentDelete(tx, {
                actorId: actor.sub,
                actorUsername: actor.username,
                targetType: 'TOPIC',
                targetId: topic.id,
                targetLabel: topic.title,
                targetUserId: topic.userId,
                reason: normalizeDeleteReason(input.reason),
              });
            });
          }
          return { ok: true };
        }),
    });

    const replies = t.router({
      list: t.procedure.input(forumRepliesListInput).query(async ({ ctx, input }) => {
        const include = { user: { select: { id: true, username: true } } };
        const surface = resolveContentSurface(input.surface, ctx.surfaceHeader);
        // A topic the viewer may not open (missing, hidden, or the author's
        // own blocked topic) answers with the same empty page as a missing
        // id, so the list cannot leak replies or probe for existence.
        const emptyPage = { items: [], nextCursor: null };
        const topic = await prisma.topic.findUnique({
          where: { id: input.topicId },
          select: { userId: true, safetyStatus: true },
        });
        if (
          !topic ||
          resolveSafetyView({
            scope: 'public',
            surface,
            status: topic.safetyStatus,
            authorId: topic.userId,
            viewerId: ctx.user?.sub,
          }).kind !== 'visible'
        ) {
          return emptyPage;
        }
        const safety = replyListSafetyWhere({ surface, viewerId: ctx.user?.sub });
        const mapPage = async (rows: ReplyWithAuthor[]) => {
          const hasMore = rows.length > input.limit;
          const sliced = hasMore ? rows.slice(0, input.limit) : rows;
          return {
            items: await mapReplyItems(prisma, sliced, { surface, viewerId: ctx.user?.sub }),
            nextCursor: hasMore ? (sliced.at(-1)?.id ?? null) : null,
          };
        };

        if (input.aroundId) {
          const target = await prisma.reply.findFirst({
            where: { id: input.aroundId, topicId: input.topicId, AND: [safety] },
            select: { id: true, createdAt: true },
          });
          if (!target) return emptyPage;
          const before = await prisma.reply.count({
            where: {
              topicId: input.topicId,
              AND: [
                safety,
                {
                  OR: [
                    { createdAt: { lt: target.createdAt } },
                    { AND: [{ createdAt: target.createdAt }, { id: { lt: target.id } }] },
                  ],
                },
              ],
            },
          });
          const rows = await prisma.reply.findMany({
            where: { topicId: input.topicId, AND: [safety] },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            skip: aroundPageSkip(before, input.limit),
            take: input.limit + 1,
            include,
          });
          return await mapPage(rows);
        }

        const items = await prisma.reply.findMany({
          where: { topicId: input.topicId, AND: [safety] },
          take: input.limit + 1,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
          include,
        });
        return await mapPage(items);
      }),

      create: replyCreateProcedure.input(replyCreateInput).mutation(async ({ ctx, input }) => {
        if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
        const topic = await prisma.topic.findUnique({
          where: { id: input.topicId },
          select: { id: true, slug: true, userId: true, safetyStatus: true },
        });
        // Only a topic the actor can open as a normal topic takes replies:
        // hidden and blocked topics answer NOT_FOUND, same as a missing id.
        if (
          !topic ||
          resolveSafetyView({
            scope: 'public',
            surface: resolveContentSurface(undefined, ctx.surfaceHeader),
            status: topic.safetyStatus,
            authorId: topic.userId,
            viewerId: ctx.user.sub,
          }).kind !== 'visible'
        ) {
          throw new TRPCError({ code: 'NOT_FOUND', message: '话题不存在' });
        }
        const actorId = ctx.user.sub;
        const decision = await contentSecurity.evaluateWrite({
          actorId,
          scene: 3,
          texts: [input.body],
          targetType: 'REPLY',
        });
        const created = await prisma.reply.create({
          data: {
            topicId: topic.id,
            userId: actorId,
            body: input.body,
            safetyStatus: decision.safetyStatus,
          },
          include: { user: { select: { id: true, username: true } } },
        });
        const finalStatus = await contentSecurity.finalizeWrite({
          decision,
          actorId,
          targetType: 'REPLY',
          targetId: created.id,
          scene: 3,
          currentStatus: created.safetyStatus,
        });
        // Reply notices need both the reply and its topic to be public.
        if (contentPublicForNotify(finalStatus, topic.safetyStatus)) {
          await notifyAfterCommit(() =>
            notifyContent(prisma, {
              actorId,
              body: created.body,
              excerpt: notificationExcerpt(created.body),
              targetType: 'REPLY',
              targetId: created.id,
              href: forumReplyHref(topic.slug, created.id),
              reply:
                topic.userId === actorId ? null : { userId: topic.userId, type: 'TOPIC_REPLY' },
            }),
          );
        }
        return {
          id: created.id,
          body: created.body,
          createdAt: created.createdAt.toISOString(),
          author: created.user,
          safetyStatus: toSafetyStatusDto(finalStatus),
        };
      }),

      delete: t.authedProcedure
        .input(z.object({ id: z.string().uuid(), reason: optionalDeleteReason }))
        .mutation(async ({ ctx, input }) => {
          if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
          const actor = ctx.user;
          const reply = await prisma.reply.findUnique({
            where: { id: input.id },
            select: { id: true, userId: true, body: true },
          });
          if (!reply) throw new TRPCError({ code: 'NOT_FOUND', message: '回帖不存在' });
          const isSelf = reply.userId === actor.sub;
          if (!isSelf) {
            const requester = await prisma.user.findUnique({
              where: { id: actor.sub },
              select: { role: true, bannedAt: true },
            });
            if (!isActiveAdmin(requester)) {
              throw new TRPCError({ code: 'FORBIDDEN', message: '没有删除权限' });
            }
          }
          if (isSelf) {
            await prisma.reply.delete({ where: { id: input.id } });
          } else {
            await prisma.$transaction(async (tx) => {
              await tx.reply.delete({ where: { id: input.id } });
              await writeContentDelete(tx, {
                actorId: actor.sub,
                actorUsername: actor.username,
                targetType: 'REPLY',
                targetId: reply.id,
                targetLabel: reply.body,
                targetUserId: reply.userId,
                reason: normalizeDeleteReason(input.reason),
              });
            });
          }
          return { ok: true };
        }),
    });

    return t.router({ topics, replies });
  }
}
