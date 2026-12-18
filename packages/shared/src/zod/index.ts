import { z } from 'zod';
import { CARD_RARITY_CODE_MAX } from '../card-rarity-code';

export const RARITY_VALUES = ['common', 'rare', 'epic', 'legendary'] as const;
export type Rarity = (typeof RARITY_VALUES)[number];

export const slugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug_format');

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type PaginationInput = z.infer<typeof paginationSchema>;

// Identity primitives reused by web / native / miniapp clients so the
// "is this username allowed" rule lives in exactly one place. The regex
// allows letters, digits, underscores and hyphens — it is intentionally
// stricter than a slug so usernames stay readable in @mentions.
export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'username_too_short')
  .max(24, 'username_too_long')
  .regex(/^[A-Za-z0-9_-]+$/, 'username_format');

/** Same cap as the login identifier, so a registered email can be used to sign in. */
export const EMAIL_MAX = 128;

export const emailSchema = z
  .string()
  .trim()
  .max(EMAIL_MAX, 'email_too_long')
  .toLowerCase()
  .email('email_format');

export const passwordSchema = z.string().min(8, 'password_too_short').max(128, 'password_too_long');

export const registerInput = z.object({
  email: emailSchema,
  username: usernameSchema,
  password: passwordSchema,
});

export const loginInput = z.object({
  identifier: z.string().trim().min(3, 'identifier_too_short').max(128, 'identifier_too_long'),
  password: passwordSchema,
});

export const changePasswordInput = z.object({
  currentPassword: passwordSchema,
  newPassword: passwordSchema,
});

export type ChangePasswordInput = z.infer<typeof changePasswordInput>;

export const requestPasswordResetInput = z.object({
  email: emailSchema,
});

export type RequestPasswordResetInput = z.infer<typeof requestPasswordResetInput>;

export const resetPasswordInput = z.object({
  token: z.string().trim().min(1).max(256),
  newPassword: passwordSchema,
});

export type ResetPasswordInput = z.infer<typeof resetPasswordInput>;

export type RegisterInput = z.infer<typeof registerInput>;
export type LoginInput = z.infer<typeof loginInput>;

export const commentContentSchema = z
  .string()
  .trim()
  .min(1, 'comment_required')
  .max(500, 'comment_too_long');

export const commentInput = z.object({
  cardSlug: slugSchema,
  content: commentContentSchema,
  parentId: z.string().uuid().optional(),
});
export type CommentInput = z.infer<typeof commentInput>;

export const seriesCommentInput = z.object({
  seriesSlug: slugSchema,
  content: commentContentSchema,
  parentId: z.string().uuid().optional(),
});
export type SeriesCommentInput = z.infer<typeof seriesCommentInput>;

/** Shared cursor page size. Callers request the default; the API rejects a larger limit. */
export const CURSOR_PAGE_LIMIT_MAX = 50;
export const CURSOR_PAGE_LIMIT_DEFAULT = 20;

const cursorPageLimit = z
  .number()
  .int()
  .min(1)
  .max(CURSOR_PAGE_LIMIT_MAX)
  .default(CURSOR_PAGE_LIMIT_DEFAULT);

/** Public content reads. Omitted (or `web`) keeps today's Web list/detail semantics. */
export const CONTENT_SURFACE_VALUES = ['web', 'miniapp'] as const;
export type ContentSurface = (typeof CONTENT_SURFACE_VALUES)[number];
export const contentSurfaceSchema = z.enum(CONTENT_SURFACE_VALUES);
/**
 * Request header naming the client surface. The miniapp tRPC client sets it
 * on every request; the api applies it when `input.surface` is omitted.
 */
export const CONTENT_SURFACE_HEADER = 'x-cardhub-surface';

export const commentRepliesListInput = z.object({
  parentId: z.string().uuid(),
  cursor: z.string().uuid().optional(),
  limit: cursorPageLimit,
  // When set, the page that contains this reply is returned and `cursor` is ignored.
  aroundId: z.string().uuid().optional(),
  surface: contentSurfaceSchema.optional(),
});
export type CommentRepliesListInput = z.infer<typeof commentRepliesListInput>;

export const commentSafetyStatusDtoSchema = z.enum([
  'pass',
  'unchecked',
  'review',
  'risky',
  'blocked',
]);

/** Preview reply on comments.listForCard / listForSeries. safetyStatus is author-only. */
export const commentReplyPreviewSchema = z.object({
  id: z.string().uuid(),
  content: z.string(),
  createdAt: z.string(),
  user: z.object({
    id: z.string().uuid(),
    username: z.string().min(1),
  }),
  safetyStatus: commentSafetyStatusDtoSchema.optional(),
});
export type CommentReplyPreview = z.infer<typeof commentReplyPreviewSchema>;
export type CommentSafetyStatusDto = z.infer<typeof commentSafetyStatusDtoSchema>;

/** Blank after trim, or only the prefilled `@username`, is not a reply. */
export function isBlankReplyContent(content: string, prefillUsernames: readonly string[]): boolean {
  const trimmed = content.trim();
  if (!trimmed) return true;
  return prefillUsernames.some((name) => trimmed === `@${name}`);
}

// Forum (M6) — Markdown body capped at 10k chars to keep XSS surface
// (rehype-sanitize) and Postgres TOAST fast paths predictable.
export const topicTitleSchema = z
  .string()
  .trim()
  .min(1, 'title_required')
  .max(120, 'title_too_long');
export const topicBodySchema = z
  .string()
  .trim()
  .min(1, 'body_required')
  .max(10_000, 'body_too_long');
export const replyBodySchema = z
  .string()
  .trim()
  .min(1, 'reply_required')
  .max(5_000, 'reply_too_long');

export const topicCreateInput = z.object({
  title: topicTitleSchema,
  body: topicBodySchema,
});
export type TopicCreateInput = z.infer<typeof topicCreateInput>;

export const topicUpdateInput = z.object({
  id: z.string().uuid(),
  title: topicTitleSchema,
  body: topicBodySchema,
});
export type TopicUpdateInput = z.infer<typeof topicUpdateInput>;

export const topicSetPinnedInput = z.object({
  id: z.string().uuid(),
  pinned: z.boolean(),
});
export type TopicSetPinnedInput = z.infer<typeof topicSetPinnedInput>;

export const replyCreateInput = z.object({
  topicId: z.string().uuid(),
  body: replyBodySchema,
});
export type ReplyCreateInput = z.infer<typeof replyCreateInput>;

/**
 * List cursors are Prisma ids. Users, cards, listings, topics, and reports
 * all use `@default(uuid())`, which is 36 characters. Shorter test ids still fit.
 */
export const CURSOR_MAX = 36;

const cursorSchema = z.string().max(CURSOR_MAX);

export const cursorPaginationInput = z.object({
  cursor: cursorSchema.optional(),
  limit: cursorPageLimit,
});
export type CursorPaginationInput = z.infer<typeof cursorPaginationInput>;

export const topicListInput = cursorPaginationInput.extend({
  surface: contentSurfaceSchema.optional(),
});
export type TopicListInput = z.infer<typeof topicListInput>;

export const topicBySlugInput = z.object({
  slug: z.string().min(1).max(96),
  surface: contentSurfaceSchema.optional(),
});
export type TopicBySlugInput = z.infer<typeof topicBySlugInput>;

/** Own notifications, newest first. `limit` stays on the shared 1–50 cursor cap. */
export const notificationListInput = cursorPaginationInput.extend({
  surface: contentSurfaceSchema.optional(),
});
export type NotificationListInput = z.infer<typeof notificationListInput>;

export const notificationMarkReadInput = z.object({
  id: z.string().uuid(),
});
export type NotificationMarkReadInput = z.infer<typeof notificationMarkReadInput>;

/** Topic replies. `limit` is 1–50, default 20. `aroundId` selects the page that contains that reply. */
export const forumRepliesListInput = cursorPaginationInput.extend({
  topicId: z.string().uuid(),
  aroundId: z.string().uuid().optional(),
  surface: contentSurfaceSchema.optional(),
});
export type ForumRepliesListInput = z.infer<typeof forumRepliesListInput>;

export const pageCursorPaginationInput = z.object({
  pageCursor: cursorSchema.optional(),
  cursor: cursorSchema.optional(),
  limit: cursorPageLimit,
});
export type PageCursorPaginationInput = z.infer<typeof pageCursorPaginationInput>;

/** `users.myTopics` / `users.myComments`: page input plus the optional surface. */
/** users.me: optional so existing callers that send no input keep working. */
export const userMeInput = z.object({ surface: contentSurfaceSchema.optional() }).optional();
export type UserMeInput = z.infer<typeof userMeInput>;

export const myContentPageInput = pageCursorPaginationInput.extend({
  surface: contentSurfaceSchema.optional(),
});
export type MyContentPageInput = z.infer<typeof myContentPageInput>;

// M7 — Trade listings + reports.
export const LISTING_KIND_VALUES = ['SELL', 'BUY'] as const;
export type ListingKind = (typeof LISTING_KIND_VALUES)[number];

export const LISTING_STATUS_VALUES = ['OPEN', 'CLOSED'] as const;
export type ListingStatus = (typeof LISTING_STATUS_VALUES)[number];

export const LISTING_CONDITION_VALUES = [
  'NEAR_MINT',
  'LIGHTLY_PLAYED',
  'MODERATELY_PLAYED',
  'HEAVILY_PLAYED',
  'DAMAGED',
] as const;
export type ListingCondition = (typeof LISTING_CONDITION_VALUES)[number];

export const LISTING_LANGUAGE_VALUES = ['ZH', 'EN', 'JA', 'OTHER'] as const;
export type ListingLanguage = (typeof LISTING_LANGUAGE_VALUES)[number];

export const TRADE_CURRENCY_VALUES = ['CNY', 'HKD', 'USD', 'JPY', 'EUR', 'TWD'] as const;
export type TradeCurrency = (typeof TRADE_CURRENCY_VALUES)[number];

export const LISTING_SORT_VALUES = ['newest', 'price_asc', 'price_desc'] as const;
export type ListingSort = (typeof LISTING_SORT_VALUES)[number];

export const REPORT_TARGET_VALUES = ['LISTING', 'TOPIC', 'REPLY', 'COMMENT'] as const;
export type ReportTargetType = (typeof REPORT_TARGET_VALUES)[number];

export const REPORT_STATUS_VALUES = ['PENDING', 'RESOLVED'] as const;
export type ReportStatus = (typeof REPORT_STATUS_VALUES)[number];

export const REPORT_RESOLVE_ACTION_VALUES = ['MARK_RESOLVED', 'REMOVE_TARGET'] as const;
export type ReportResolveAction = (typeof REPORT_RESOLVE_ACTION_VALUES)[number];

// ISO 4217 codes are exactly three uppercase letters. We don't enumerate the
// full set because cardhub's audience picks per-listing (CNY default with
// USD/JPY common second). The format check at least catches typos.
export const currencyCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'currency_format');

/**
 * Decimal(12, 2) prints in 13 characters (`9999999999.99`). 64 leaves room for
 * the leading zeros, extra fraction digits, and short scientific notation
 * (`1e2`) that the publish form accepts via `Number()`, without taking a
 * multi-kilobyte digit string.
 */
export const LISTING_PRICE_STRING_MAX = 64;

export const listingPriceSchema = z
  .union([z.number(), z.string().max(LISTING_PRICE_STRING_MAX)])
  .transform((val, ctx) => {
    const asNumber = typeof val === 'number' ? val : Number(val);
    if (!Number.isFinite(asNumber) || asNumber < 0 || asNumber > 9_999_999_999.99) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'price_range',
      });
      return z.NEVER;
    }
    // Round to 2 decimals to match Decimal(12, 2) on the database side.
    return Math.round(asNumber * 100) / 100;
  });

/** Same ceiling as the admin image fields. */
export const LISTING_IMAGE_URL_MAX = 2048;

/** Publish form rejects a fifth photo before it calls the API. */
export const LISTING_IMAGE_MAX_COUNT = 4;

export const listingPublishInput = z.object({
  cardSlug: slugSchema,
  kind: z.enum(LISTING_KIND_VALUES),
  price: listingPriceSchema.optional(),
  currency: currencyCodeSchema.default('CNY'),
  // Cap at 4 to match the publish form ("每行一个 https 链接，最多 4 张").
  // Each URL matches the admin image fields and stays well under the 100kb body cap.
  imageUrls: z
    .array(
      z
        .string()
        .trim()
        .max(LISTING_IMAGE_URL_MAX)
        .url('image_https')
        .refine((url) => url.toLowerCase().startsWith('https://'), {
          message: 'image_https',
        }),
    )
    .max(LISTING_IMAGE_MAX_COUNT, 'image_too_many')
    .default([]),
  contact: z.string().trim().min(2, 'contact_too_short').max(200, 'contact_too_long'),
  note: z.string().trim().max(500, 'note_too_long').optional(),
  condition: z.enum(LISTING_CONDITION_VALUES).optional(),
  language: z.enum(LISTING_LANGUAGE_VALUES).optional(),
  variantNote: z.string().trim().max(40, 'variant_note_too_long').optional(),
});
export type ListingPublishInput = z.infer<typeof listingPublishInput>;

export const listingListInput = cursorPaginationInput.extend({
  cardSlug: slugSchema.optional(),
  kind: z.enum(LISTING_KIND_VALUES).optional(),
  condition: z.enum(LISTING_CONDITION_VALUES).optional(),
  language: z.enum(LISTING_LANGUAGE_VALUES).optional(),
  minPrice: listingPriceSchema.optional(),
  maxPrice: listingPriceSchema.optional(),
  currency: z.enum(TRADE_CURRENCY_VALUES).optional(),
  sort: z.enum(LISTING_SORT_VALUES).default('newest'),
  surface: contentSurfaceSchema.optional(),
});
export type ListingListInput = z.infer<typeof listingListInput>;

export const listingMineInput = pageCursorPaginationInput.extend({
  cursor: cursorSchema.optional(),
  surface: contentSurfaceSchema.optional(),
});
export type ListingMineInput = z.infer<typeof listingMineInput>;

export const reportCreateInput = z.object({
  targetType: z.enum(REPORT_TARGET_VALUES),
  targetId: z.string().uuid(),
  reason: z.string().trim().min(4, 'reason_too_short').max(500, 'reason_too_long'),
});
export type ReportCreateInput = z.infer<typeof reportCreateInput>;

export const reportListInput = cursorPaginationInput.extend({
  status: z.enum(REPORT_STATUS_VALUES).optional(),
});
export type ReportListInput = z.infer<typeof reportListInput>;

export const reportResolveInput = z.object({
  id: z.string().uuid(),
  action: z.enum(REPORT_RESOLVE_ACTION_VALUES),
  resolution: z.string().trim().max(500, 'resolution_too_long').optional(),
});
export type ReportResolveInput = z.infer<typeof reportResolveInput>;

/**
 * Signed `{ sub, username }` JWTs are a few hundred characters. 2048 leaves
 * room for extra registered claims without accepting an arbitrary blob.
 */
export const AUTH_TOKEN_MAX = 2048;

export const authTokenSchema = z.string().max(AUTH_TOKEN_MAX);

const adminImageUrlSchema = z
  .string()
  .trim()
  .max(LISTING_IMAGE_URL_MAX)
  .refine(
    (value) => value === '' || value.startsWith('https://') || value.startsWith('gradient:'),
    'image_url',
  )
  .optional();

/**
 * Seed attributes are a handful of short keys (`cost`, `type`, `随从`).
 * The editor does not set maxLength, so these caps stay wide, but 40 keys of
 * 64 and 500 characters stay under the 100kb JSON body cap even as CJK.
 */
export const ADMIN_ATTRIBUTE_MAX_KEYS = 40;
export const ADMIN_ATTRIBUTE_KEY_MAX = 64;
export const ADMIN_ATTRIBUTE_VALUE_MAX = 500;

export const adminAttributeValueSchema = z.union([
  z.string().max(ADMIN_ATTRIBUTE_VALUE_MAX),
  z.number(),
  z.boolean(),
]);
export const adminAttributesSchema = z
  .record(z.string().max(ADMIN_ATTRIBUTE_KEY_MAX), adminAttributeValueSchema)
  .refine((value) => Object.keys(value).length <= ADMIN_ATTRIBUTE_MAX_KEYS, {
    message: 'attributes_too_many',
  });

/** Printed card number. Empty string clears it. The grid renders a leading #. */
export const CARD_NUMBER_MAX = 20;

/** Subsets one series may hold, stored plus new (import `TOO_MANY_SUBSETS`). */
export const SUBSETS_PER_SERIES_MAX = 20;

export const SUBSET_KIND_VALUES = ['BASE', 'INSERT'] as const;
export type SubsetKindValue = (typeof SUBSET_KIND_VALUES)[number];

/** Omitted sort keeps the historical `createdAt` ascending order. */
export const SERIES_LIST_SORT_VALUES = [
  'createdAtAsc',
  'createdAtDesc',
  'releaseDateAsc',
  'releaseDateDesc',
] as const;
export type SeriesListSort = (typeof SERIES_LIST_SORT_VALUES)[number];

const RELEASE_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Calendar date `YYYY-MM-DD`. Rejects impossible days such as 2024-02-31. */
export const releaseDateSchema = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    const match = RELEASE_DATE_PATTERN.exec(value);
    if (!match) {
      ctx.addIssue({ code: 'custom', message: 'invalid_date' });
      return;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      ctx.addIssue({ code: 'custom', message: 'invalid_date' });
    }
  });

/** Empty string clears the value. Omitted leaves the stored value alone. */
export const optionalSlugOrEmpty = z.union([slugSchema, z.literal('')]).optional();
export const optionalReleaseDateInput = z.union([releaseDateSchema, z.literal('')]).optional();

const catalogSortOrderSchema = z.number().int().min(-2_147_483_648).max(2_147_483_647);

export const seriesListInput = paginationSchema.extend({
  categorySlug: slugSchema.optional(),
  year: z.number().int().min(1).max(9999).optional(),
  sort: z.enum(SERIES_LIST_SORT_VALUES).optional(),
  /** Inclusive `YYYY-MM-DD` upper bound on `releaseDate`. Null dates do not match. */
  releasedOnOrBefore: releaseDateSchema.optional(),
});
export type SeriesListInput = z.infer<typeof seriesListInput>;

export const seriesBySlugInput = z.object({
  slug: slugSchema,
  /** When omitted or true, the nested `cards` list is included. Web passes false. */
  includeCards: z.boolean().optional(),
});
export type SeriesBySlugInput = z.infer<typeof seriesBySlugInput>;

/** Checklist order. `number` compares the printed card number, not the slug. */
export const CARD_SERIES_LIST_SORT_VALUES = ['number', 'name', 'rarity', 'created'] as const;
export type CardSeriesListSort = (typeof CARD_SERIES_LIST_SORT_VALUES)[number];

export const CARD_SERIES_LIST_PAGE_SIZE_DEFAULT = 60;
export const CARD_SERIES_LIST_PAGE_SIZE_MAX = 100;
export const CARD_SERIES_LIST_PAGE_MAX = 10_000;
export const CARD_SERIES_LIST_QUERY_MAX = 200;

const cardsListBySeriesQuery = z
  .string()
  .trim()
  .max(CARD_SERIES_LIST_QUERY_MAX)
  .optional()
  .transform((value) => (value === undefined || value.length === 0 ? undefined : value));

/**
 * CH-239: official rarity code filter, matched exactly against the trimmed
 * `attributes.稀有度`. Length counts code points after trim (`★★★` is 3).
 * Blank is treated as omitted, like `q`.
 */
const cardsListBySeriesRarityCode = z
  .string()
  .trim()
  .refine((value) => [...value].length <= CARD_RARITY_CODE_MAX, { message: 'too_big' })
  .optional()
  .transform((value) => (value === undefined || value.length === 0 ? undefined : value));

/**
 * Page and page size stay JSON numbers. Unlike `series.list`, strings are
 * not coerced: a query-string number is an input error.
 */
export const cardsListBySeriesInput = z.object({
  seriesSlug: slugSchema,
  q: cardsListBySeriesQuery,
  rarity: z.enum(RARITY_VALUES).optional(),
  /** CH-239: optional, combines with `q`, `rarity`, `subsetSlug`, `includeParallels`. */
  rarityCode: cardsListBySeriesRarityCode,
  subsetSlug: slugSchema.optional(),
  sort: z.enum(CARD_SERIES_LIST_SORT_VALUES).default('number'),
  page: z.number().int().min(1).max(CARD_SERIES_LIST_PAGE_MAX).default(1),
  pageSize: z
    .number()
    .int()
    .min(1)
    .max(CARD_SERIES_LIST_PAGE_SIZE_MAX)
    .default(CARD_SERIES_LIST_PAGE_SIZE_DEFAULT),
  /** Default false hides parallels. Omitted and false share one cache key. */
  includeParallels: z.boolean().default(false),
});
export type CardsListBySeriesInput = z.infer<typeof cardsListBySeriesInput>;

export const adminSeriesUpsertInput = z.object({
  slug: slugSchema,
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(5000).optional(),
  coverUrl: adminImageUrlSchema,
  categorySlug: optionalSlugOrEmpty,
  releaseDate: optionalReleaseDateInput,
});
export type AdminSeriesUpsertInput = z.infer<typeof adminSeriesUpsertInput>;

/** Parallel name after trim. Matches the admin form maxLength. */
export const PARALLEL_NAME_MAX = 40;

/**
 * Markdown long description. Count is JavaScript characters after trim,
 * not bytes. Null and empty mean no long description.
 */
export const CARD_BODY_MAX = 20_000;

/** Stored print-run total. Null means unnumbered. PostgreSQL INTEGER upper bound. */
export const PRINT_RUN_MIN = 1;
export const PRINT_RUN_MAX = 2_147_483_647;

/**
 * Empty string clears the link. Omitted leaves the stored link alone.
 * A non-empty value is a card slug.
 */
export const parallelOfSlugInput = z.union([slugSchema, z.literal('')]).optional();

/** Trimmed. Empty is allowed here; the write path rejects it when a base is set. */
export const parallelNameInput = z.string().trim().max(PARALLEL_NAME_MAX).optional();

/**
 * JSON number or null. Strings are not coerced. Null clears the total.
 * Omitted leaves the stored value alone.
 */
export const printRunInput = z
  .number()
  .int()
  .min(PRINT_RUN_MIN, 'print_run_min')
  .max(PRINT_RUN_MAX)
  .nullable()
  .optional();

/**
 * Omitted leaves the stored value on update. Null clears it.
 * Empty after trim is stored as null by the write path.
 */
export const cardBodyInput = z
  .string()
  .trim()
  .max(CARD_BODY_MAX, 'card_body_too_long')
  .nullable()
  .optional();

export const adminCardUpsertInput = z.object({
  slug: slugSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(5000).optional(),
  rarity: z.enum(RARITY_VALUES),
  imageUrl: adminImageUrlSchema,
  attributes: adminAttributesSchema.default({}),
  seriesSlug: slugSchema,
  cardNumber: z.string().trim().max(CARD_NUMBER_MAX).optional(),
  subsetSlug: optionalSlugOrEmpty,
  parallelOfSlug: parallelOfSlugInput,
  parallelName: parallelNameInput,
  printRun: printRunInput,
  body: cardBodyInput,
});
export type AdminCardUpsertInput = z.infer<typeof adminCardUpsertInput>;

export const adminCategoryUpsertInput = z.object({
  slug: slugSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(5000).optional(),
  sortOrder: catalogSortOrderSchema.default(0),
});
export type AdminCategoryUpsertInput = z.infer<typeof adminCategoryUpsertInput>;

export const adminCategoryDeleteInput = z.object({
  slug: slugSchema,
});
export type AdminCategoryDeleteInput = z.infer<typeof adminCategoryDeleteInput>;

/**
 * CH-214 news. Only admins write (D10). The slug is fixed after create, so an
 * update names the article by slug and cannot carry a new one: these inputs
 * are strict, and an unknown key is a 400 instead of being dropped.
 */
export const ARTICLE_TITLE_MAX = 120;
export const ARTICLE_SUMMARY_MAX = 300;
export const ARTICLE_BODY_MAX = 20_000;
export const ARTICLE_SOURCE_URL_MAX = 2048;
export const NEWS_CATEGORY_NAME_MAX = 120;
export const NEWS_LIST_LIMIT_DEFAULT = 20;
export const NEWS_LIST_LIMIT_MAX = 50;
/** base64url of an ISO instant, "|", and a uuid is 82 characters. */
export const NEWS_CURSOR_MAX = 96;

export const ARTICLE_STATUS_VALUES = ['DRAFT', 'PUBLISHED'] as const;
export type ArticleStatusValue = (typeof ARTICLE_STATUS_VALUES)[number];

/** https only, a non-empty host, no whitespace or backslash. Does not need the URL global (miniapp). */
export function isHttpsLink(value: string): boolean {
  if (!value.startsWith('https://') || /[\s\\]/.test(value)) return false;
  const host = value.slice('https://'.length).split(/[/?#]/)[0] ?? '';
  return host.length > 0;
}

/** Empty string means no link. Anything else must be https. */
const articleSourceUrlSchema = z
  .string()
  .trim()
  .max(ARTICLE_SOURCE_URL_MAX, 'source_url_too_long')
  .refine((value) => value === '' || isHttpsLink(value), 'source_url')
  .optional();

export const articleUpsertInput = z.strictObject({
  slug: slugSchema,
  title: z.string().trim().min(1, 'title_required').max(ARTICLE_TITLE_MAX, 'title_too_long'),
  summary: z
    .string()
    .trim()
    .min(1, 'summary_required')
    .max(ARTICLE_SUMMARY_MAX, 'summary_too_long'),
  body: z.string().trim().min(1, 'body_required').max(ARTICLE_BODY_MAX, 'body_too_long'),
  /** Same rule as the series cover. */
  coverUrl: adminImageUrlSchema,
  /** Omitted or empty means no category. */
  categorySlug: optionalSlugOrEmpty,
  status: z.enum(ARTICLE_STATUS_VALUES).default('DRAFT'),
  sourceUrl: articleSourceUrlSchema,
});
export type ArticleUpsertInput = z.infer<typeof articleUpsertInput>;

export const articleSlugInput = z.strictObject({
  slug: slugSchema,
});
export type ArticleSlugInput = z.infer<typeof articleSlugInput>;

export const newsCategoryUpsertInput = z.strictObject({
  slug: slugSchema,
  name: z.string().trim().min(1, 'name_required').max(NEWS_CATEGORY_NAME_MAX, 'name_too_long'),
  sortOrder: catalogSortOrderSchema.default(0),
});
export type NewsCategoryUpsertInput = z.infer<typeof newsCategoryUpsertInput>;

export const newsCategorySlugInput = z.strictObject({
  slug: slugSchema,
});
export type NewsCategorySlugInput = z.infer<typeof newsCategorySlugInput>;

/**
 * Partial update. An omitted field keeps its stored value. An explicit null
 * clears a nullable field (coverUrl, categorySlug, sourceUrl); '' does the
 * same, as on create. title, summary, body, and status do not accept null.
 * The slug names the article and cannot change.
 */
export const articleUpdateInput = z.strictObject({
  slug: slugSchema,
  title: z
    .string()
    .trim()
    .min(1, 'title_required')
    .max(ARTICLE_TITLE_MAX, 'title_too_long')
    .optional(),
  summary: z
    .string()
    .trim()
    .min(1, 'summary_required')
    .max(ARTICLE_SUMMARY_MAX, 'summary_too_long')
    .optional(),
  body: z.string().trim().min(1, 'body_required').max(ARTICLE_BODY_MAX, 'body_too_long').optional(),
  coverUrl: adminImageUrlSchema.nullable(),
  categorySlug: z.union([slugSchema, z.literal(''), z.null()]).optional(),
  status: z.enum(ARTICLE_STATUS_VALUES).optional(),
  sourceUrl: articleSourceUrlSchema.nullable(),
});
export type ArticleUpdateInput = z.infer<typeof articleUpdateInput>;

/** Partial update of a news category. Omitted name or sortOrder keeps its value. */
export const newsCategoryUpdateInput = z.strictObject({
  slug: slugSchema,
  name: z
    .string()
    .trim()
    .min(1, 'name_required')
    .max(NEWS_CATEGORY_NAME_MAX, 'name_too_long')
    .optional(),
  sortOrder: catalogSortOrderSchema.optional(),
});
export type NewsCategoryUpdateInput = z.infer<typeof newsCategoryUpdateInput>;

/**
 * tRPC 11 useInfiniteQuery adds direction to every page request. The news
 * list inputs are strict, so they accept that key and nothing else extra.
 */
const infiniteDirection = z.enum(['forward', 'backward']).optional();

export const newsListInput = z
  .strictObject({
    categorySlug: slugSchema.optional(),
    direction: infiniteDirection,
    cursor: z.string().min(1).max(NEWS_CURSOR_MAX).optional(),
    limit: z.number().int().min(1).max(NEWS_LIST_LIMIT_MAX).optional(),
  })
  .optional();
export type NewsListInput = z.infer<typeof newsListInput>;

/** Admin article list (CH-214 §9-1): drafts included, newest edit first. */
export const adminNewsListInput = z
  .strictObject({
    status: z.enum(ARTICLE_STATUS_VALUES).optional(),
    direction: infiniteDirection,
    cursor: z.string().min(1).max(NEWS_CURSOR_MAX).optional(),
    limit: z.number().int().min(1).max(NEWS_LIST_LIMIT_MAX).optional(),
  })
  .optional();
export type AdminNewsListInput = z.infer<typeof adminNewsListInput>;

export const adminSubsetListInput = z.object({
  seriesSlug: slugSchema,
});
export type AdminSubsetListInput = z.infer<typeof adminSubsetListInput>;

export const adminSubsetUpsertInput = z.object({
  seriesSlug: slugSchema,
  slug: slugSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(5000, 'description_too_long').optional(),
  kind: z.enum(SUBSET_KIND_VALUES),
  sortOrder: catalogSortOrderSchema.default(0),
});
export type AdminSubsetUpsertInput = z.infer<typeof adminSubsetUpsertInput>;

export const adminSubsetDeleteInput = z.object({
  seriesSlug: slugSchema,
  slug: slugSchema,
});
export type AdminSubsetDeleteInput = z.infer<typeof adminSubsetDeleteInput>;

/** Optional admin delete reason. Trimmed, then 0–500 characters. */
export const DELETE_REASON_MAX = 500;

export const optionalDeleteReason = z
  .string()
  .trim()
  .max(DELETE_REASON_MAX, { message: 'delete_reason_too_long' })
  .optional();

export const adminSeriesDeleteInput = z.object({
  slug: slugSchema,
  force: z.boolean().default(false),
  reason: optionalDeleteReason,
});
export type AdminSeriesDeleteInput = z.infer<typeof adminSeriesDeleteInput>;

export const adminCardDeleteInput = z.object({
  slug: slugSchema,
  reason: optionalDeleteReason,
});
export type AdminCardDeleteInput = z.infer<typeof adminCardDeleteInput>;

export const adminCatalogImportInput = z.object({
  data: z.unknown(),
  dryRun: z.boolean().default(true),
});
export type AdminCatalogImportInput = z.infer<typeof adminCatalogImportInput>;

export const ADMIN_USER_STATUS_VALUES = ['active', 'banned'] as const;
export type AdminUserStatus = (typeof ADMIN_USER_STATUS_VALUES)[number];

/** Ban and unban reasons are required after trim, and at most 500 characters. */
export const BAN_REASON_MAX = 500;

export const adminUsersListInput = z.object({
  q: z.string().trim().max(EMAIL_MAX).optional(),
  status: z.enum(ADMIN_USER_STATUS_VALUES).optional(),
  cursor: cursorSchema.optional(),
  limit: cursorPageLimit,
});
export type AdminUsersListInput = z.infer<typeof adminUsersListInput>;

export const adminUserBanInput = z.object({
  userId: z.string().uuid(),
  reason: z.string().trim().min(1).max(BAN_REASON_MAX),
});
export type AdminUserBanInput = z.infer<typeof adminUserBanInput>;

export const AUDIT_ACTION_VALUES = [
  'USER_BAN',
  'USER_UNBAN',
  'CONTENT_DELETE',
  'REPORT_RESOLVE',
] as const;
export type AuditAction = (typeof AUDIT_ACTION_VALUES)[number];

export const adminAuditListInput = z.object({
  action: z.enum(AUDIT_ACTION_VALUES).optional(),
  user: z.string().trim().min(1).max(24).optional(),
  cursor: cursorSchema.optional(),
  limit: z.number().int().min(1).max(50).default(50),
});
export type AdminAuditListInput = z.infer<typeof adminAuditListInput>;

/** Inclusive bounds for how many copies of one card a person can record. */
export const COLLECTION_OWNED_COUNT_MIN = 0;
export const COLLECTION_OWNED_COUNT_MAX = 99;

export const collectionOwnedCountSchema = z
  .number('collection_quantity')
  .int('collection_quantity')
  .min(COLLECTION_OWNED_COUNT_MIN, 'collection_quantity')
  .max(COLLECTION_OWNED_COUNT_MAX, 'collection_quantity');

export const collectionUpsertInput = z.object({
  cardSlug: slugSchema,
  ownedCount: collectionOwnedCountSchema,
  wanted: z.boolean(),
});
export type CollectionUpsertInput = z.infer<typeof collectionUpsertInput>;

/** `all` is every stored row. `owned` is ownedCount > 0. `wanted` is wanted. */
export const COLLECTION_LIST_STATE_VALUES = ['all', 'owned', 'wanted'] as const;
export type CollectionListState = (typeof COLLECTION_LIST_STATE_VALUES)[number];

export const collectionListInput = z.object({
  cursor: z.string().max(CURSOR_MAX).optional(),
  limit: cursorPageLimit,
  state: z.enum(COLLECTION_LIST_STATE_VALUES).default('all'),
});
export type CollectionListInput = z.infer<typeof collectionListInput>;

export const collectionByCardInput = z.object({
  cardSlug: slugSchema,
});
export type CollectionByCardInput = z.infer<typeof collectionByCardInput>;

export {
  METRICS_RANGE_MAX_DAYS,
  adminMetricsInput,
  formatUtcCalendarDate,
  inclusiveUtcDayCount,
  utcCalendarDate,
  utcCalendarDateFromInstant,
} from './metrics';
export type { AdminMetricsInput } from './metrics';

export {
  RELEASE_CURSOR_MAX,
  RELEASE_LIST_LIMIT_DEFAULT,
  RELEASE_LIST_LIMIT_MAX,
  RELEASE_NOTE_MAX,
  RELEASE_RANGE_MAX_DAYS,
  RELEASE_SOURCE_URL_MAX,
  RELEASE_TITLE_MAX,
  adminReleasesListInput,
  parseShanghaiCivilDate,
  releaseCreateInput,
  releaseDeleteInput,
  releaseGetByIdInput,
  releaseUpdateInput,
  releasesListInput,
  shanghaiCivilDate,
  shanghaiMonthBounds,
  shanghaiYearMonth,
  storedReleaseDate,
} from './release';
export type {
  AdminReleasesListInput,
  ReleaseCreateInput,
  ReleaseDatePrecisionValue,
  ReleaseGetByIdInput,
  ReleaseDeleteInput,
  ReleaseRegionValue,
  ReleaseUpdateInput,
  ReleasesListInput,
} from './release';

export {
  UPLOAD_CONTENT_TYPES,
  UPLOAD_PURPOSES,
  UPLOAD_SIZE_MAX,
  createPresignedPutInput,
  createPresignedPutResult,
} from './uploads';
export type {
  CreatePresignedPutInput,
  CreatePresignedPutResult,
  UploadContentType,
  UploadPurpose,
} from './uploads';

export {
  WECHAT_JS_CODE_MAX,
  WECHAT_OPENID_MAX,
  WECHAT_OPENID_MIN,
  recordMiniappVisitInput,
  recordMiniappVisitResult,
} from './content-security';
export type { RecordMiniappVisitInput, RecordMiniappVisitResult } from './content-security';
