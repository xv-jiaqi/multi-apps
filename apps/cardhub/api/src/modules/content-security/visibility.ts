import { Prisma } from '@prisma/client';
import type { ContentSurface } from '@repo/shared';

export type ContentSafetyStatusName = 'UNCHECKED' | 'REVIEW' | 'PASS' | 'RISKY';
export type ContentSafetyResultName = 'unchecked' | 'pass' | 'review' | 'risky' | 'pending';

/** Structural filter shared by topics, replies, comments, and listings. */
export type PublicSafetyWhere =
  | { safetyStatus: 'PASS' }
  | { safetyStatus: { in: Array<'PASS' | 'UNCHECKED'> } }
  | {
      OR: [
        { safetyStatus: 'PASS' } | { safetyStatus: { in: Array<'PASS' | 'UNCHECKED'> } },
        { safetyStatus: 'REVIEW'; userId: string },
      ];
    };

/**
 * Which surface's visibility rules apply: the stricter of the explicit
 * `input.surface` and the `x-cardhub-surface` header (parsed in the tRPC
 * context; an invalid header already reads as `miniapp`). `miniapp` is the
 * stricter one: public reads show only PASS plus the viewer's own REVIEW,
 * and "my" lists keep an author's own RISKY row as the `blocked` status. With
 * neither set the surface is `web`, so web and native keep their default.
 */
export function resolveContentSurface(
  surface: ContentSurface | undefined,
  headerSurface?: ContentSurface,
): ContentSurface {
  if (surface === 'miniapp' || headerSurface === 'miniapp') return 'miniapp';
  return 'web';
}

export function toSafetyStatusDto(
  status: ContentSafetyStatusName,
): Exclude<ContentSafetyResultName, 'pending'> {
  if (status === 'UNCHECKED') return 'unchecked';
  if (status === 'REVIEW') return 'review';
  if (status === 'PASS') return 'pass';
  return 'risky';
}

export type SafetyStatusDto = Exclude<ContentSafetyResultName, 'pending'>;

/**
 * Status DTO for responses that may carry an author's own blocked row.
 * `'risky'` stays in the union so existing clients keep type-checking
 * (contract is add-only); author views send `'blocked'` instead.
 */
export type AuthorSafetyStatusDto = SafetyStatusDto | 'blocked';

/** Widen a visible row's status to the author-view union. */
export function authorSafetyStatus(status: SafetyStatusDto): AuthorSafetyStatusDto {
  return status;
}

/** Status for the author's own RISKY row. */
export function blockedSafetyStatus(): AuthorSafetyStatusDto {
  return 'blocked';
}

/** Signed-in viewer who wrote the row. Missing or empty ids never match. */
function isAuthorViewer(args: { authorId: string; viewerId?: string | null }): boolean {
  return (
    typeof args.viewerId === 'string' && args.viewerId.length > 0 && args.viewerId === args.authorId
  );
}

/**
 * What one viewer may see of one row:
 * - `hidden`: treat as missing (NOT_FOUND / left out of the list);
 * - `blocked`: the signed-in author's own RISKY row (public reads on every
 *   surface, owner reads on miniapp only); send the status only, never the
 *   original text;
 * - `visible`: send the row with its status.
 *
 * `public` reads follow the surface rules (`isVisibleOnSurface`). `owner`
 * reads ("my" lists) show every non-RISKY row to its author and nothing to
 * anyone else. A RISKY row is `blocked` for its author on public reads
 * (web renders the blocked notice on the topic detail, CH-253 §9-1) and on
 * miniapp owner reads; web owner reads keep it `hidden`, so web leaves the
 * row out of "my" lists. Everyone else gets `hidden`.
 * Fail-closed: no viewer id, or a viewer id that is not the author, never
 * reaches REVIEW or RISKY rows.
 */
export type SafetyView =
  | { kind: 'hidden' }
  | { kind: 'blocked' }
  | { kind: 'visible'; safetyStatus: SafetyStatusDto };

export function resolveSafetyView(args: {
  scope: 'owner' | 'public';
  surface: ContentSurface;
  status: ContentSafetyStatusName;
  authorId: string;
  viewerId?: string | null;
}): SafetyView {
  const isAuthor = isAuthorViewer({ authorId: args.authorId, viewerId: args.viewerId });
  if (args.status === 'RISKY') {
    // Public reads (detail pages) tell the author on every surface; web
    // "my" lists keep leaving the row out (`ownerSafetyWhere`).
    const authorSeesBlocked = args.scope === 'public' || args.surface === 'miniapp';
    return isAuthor && authorSeesBlocked ? { kind: 'blocked' } : { kind: 'hidden' };
  }
  if (args.scope === 'owner') {
    return isAuthor
      ? { kind: 'visible', safetyStatus: toSafetyStatusDto(args.status) }
      : { kind: 'hidden' };
  }
  return isVisibleOnSurface({
    surface: args.surface,
    status: args.status,
    authorId: args.authorId,
    viewerId: args.viewerId,
  })
    ? { kind: 'visible', safetyStatus: toSafetyStatusDto(args.status) }
    : { kind: 'hidden' };
}

/**
 * Whether a notification may carry its stored excerpt and link to a target.
 * A notification is not an owner view: it goes to the mentioned user, the
 * topic author, or the content author, so it follows the anonymous public
 * view of the target on this surface. RISKY and REVIEW (for everyone, author
 * included) and miniapp UNCHECKED are withheld. Fail-closed by design: no
 * viewer id is passed, so no row is ever shown because of who reads it.
 */
export function notificationTargetVisible(args: {
  surface: ContentSurface;
  status: ContentSafetyStatusName;
}): boolean {
  return (
    resolveSafetyView({
      scope: 'public',
      surface: args.surface,
      status: args.status,
      authorId: '',
      viewerId: null,
    }).kind === 'visible'
  );
}

/**
 * Write-time gate for notifications (mentions and reply notices). Send only
 * when every row in the chain is publicly visible on web: the new content,
 * plus the topic of a reply or the parent of a comment reply. Otherwise the
 * read-time gate (`notificationTargetVisible`) would empty the row while it
 * still counts as unread. Web is the loosest public surface, so UNCHECKED
 * still notifies; a later PASS does not send the skipped notifications.
 */
export function contentPublicForNotify(
  content: ContentSafetyStatusName,
  ...ancestors: ContentSafetyStatusName[]
): boolean {
  // The content's own status is a required argument, so a call can never
  // pass an empty list and get a vacuous `true`.
  return [content, ...ancestors].every((status) =>
    notificationTargetVisible({ surface: 'web', status }),
  );
}

/**
 * Extra filter for "my" lists, so a page is not short of rows that
 * `resolveSafetyView` would drop: web leaves RISKY rows out in the query.
 * Keep in step with the RISKY branch of `resolveSafetyView`.
 */
export function ownerSafetyWhere(args: {
  surface: ContentSurface;
}): { safetyStatus: { not: 'RISKY' } } | Record<string, never> {
  return args.surface === 'miniapp' ? {} : { safetyStatus: { not: 'RISKY' } };
}

/**
 * Public list/detail filter. Default `web` keeps today's behaviour for
 * UNCHECKED rows. Miniapp public reads only return PASS, plus the viewer's
 * own REVIEW rows.
 */
export function publicSafetyWhere(args: {
  surface: ContentSurface;
  viewerId?: string | null;
}): PublicSafetyWhere {
  const viewerId = args.viewerId ?? undefined;
  if (args.surface === 'miniapp') {
    if (viewerId) {
      return {
        OR: [{ safetyStatus: 'PASS' }, { safetyStatus: 'REVIEW', userId: viewerId }],
      };
    }
    return { safetyStatus: 'PASS' };
  }
  if (viewerId) {
    return {
      OR: [
        { safetyStatus: { in: ['PASS', 'UNCHECKED'] } },
        { safetyStatus: 'REVIEW', userId: viewerId },
      ],
    };
  }
  return { safetyStatus: { in: ['PASS', 'UNCHECKED'] } };
}

/** Reports use `reporterId` instead of `userId`. */
export function publicReportSafetyWhere(args: {
  surface: ContentSurface;
  viewerId?: string | null;
}): Prisma.ReportWhereInput {
  const viewerId = args.viewerId ?? undefined;
  if (args.surface === 'miniapp') {
    if (viewerId) {
      return {
        OR: [{ safetyStatus: 'PASS' }, { safetyStatus: 'REVIEW', reporterId: viewerId }],
      };
    }
    return { safetyStatus: 'PASS' };
  }
  if (viewerId) {
    return {
      OR: [
        { safetyStatus: { in: ['PASS', 'UNCHECKED'] } },
        { safetyStatus: 'REVIEW', reporterId: viewerId },
      ],
    };
  }
  return { safetyStatus: { in: ['PASS', 'UNCHECKED'] } };
}

export function isVisibleOnSurface(args: {
  surface: ContentSurface;
  status: ContentSafetyStatusName;
  authorId: string;
  viewerId?: string | null;
}): boolean {
  const { surface, status, authorId, viewerId } = args;
  if (status === 'RISKY') return false;
  if (status === 'PASS') return true;
  if (status === 'UNCHECKED') return surface !== 'miniapp';
  return isAuthorViewer({ authorId, viewerId });
}

export function publicSafetySql(args: {
  surface: ContentSurface;
  viewerId?: string | null;
  alias: string;
}): Prisma.Sql {
  const status = Prisma.raw(`"${args.alias}"."safetyStatus"`);
  const author = Prisma.raw(`"${args.alias}"."userId"`);
  const viewerId = args.viewerId ?? undefined;
  if (args.surface === 'miniapp') {
    if (viewerId) {
      return Prisma.sql`(${status} = 'PASS' OR (${status} = 'REVIEW' AND ${author} = ${viewerId}))`;
    }
    return Prisma.sql`${status} = 'PASS'`;
  }
  if (viewerId) {
    return Prisma.sql`(${status} IN ('PASS', 'UNCHECKED') OR (${status} = 'REVIEW' AND ${author} = ${viewerId}))`;
  }
  return Prisma.sql`${status} IN ('PASS', 'UNCHECKED')`;
}

/**
 * Keep the stricter of the previous row status and this write's decision.
 * REVIEW/RISKY must not fall through to UNCHECKED or PASS when an edit
 * cannot be re-checked (no credentials / no openid); that would publish
 * previously held content on the web list. UNCHECKED may be promoted to
 * PASS after a real check (spec: 补检通过). PASS may fall back to
 * UNCHECKED when this edit could not be checked.
 */
export function mergeSafetyStatus(
  previous: ContentSafetyStatusName | undefined,
  next: ContentSafetyStatusName,
): ContentSafetyStatusName {
  if (previous === 'RISKY') return 'RISKY';
  if (next === 'RISKY') return 'RISKY';
  if (previous === 'REVIEW') return 'REVIEW';
  return next;
}

/**
 * CH-266 §8: on web, a signed-in viewer also gets their own RISKY replies.
 * Miniapp keeps the unchanged public filter (§8-2).
 */
export function replyListSafetyWhere(args: {
  surface: ContentSurface;
  viewerId?: string | null;
}): Prisma.ReplyWhereInput {
  const base = publicSafetyWhere(args);
  const viewerId = args.viewerId ?? undefined;
  if (args.surface !== 'web' || !viewerId) return base;
  return { OR: [base, { safetyStatus: 'RISKY', userId: viewerId }] };
}

/**
 * Batch J item 48: replyCount is the number of replies this viewer can see in
 * the reply list. One groupBy for any number of topics (no per-topic query).
 */
export async function countVisibleReplies(
  prisma: {
    reply: {
      groupBy(args: {
        by: ['topicId'];
        where: Prisma.ReplyWhereInput;
        _count: { _all: true };
      }): Promise<Array<{ topicId: string; _count: { _all: number } }>>;
    };
  },
  topicIds: string[],
  args: { surface: ContentSurface; viewerId?: string | null },
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (topicIds.length === 0) return counts;
  const rows = await prisma.reply.groupBy({
    by: ['topicId'],
    where: { topicId: { in: topicIds }, AND: [replyListSafetyWhere(args)] },
    _count: { _all: true },
  });
  for (const row of rows) counts.set(row.topicId, row._count._all);
  return counts;
}
