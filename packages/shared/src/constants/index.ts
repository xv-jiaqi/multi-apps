export const APP_NAME = 'Cardhub';

export const SUPPORTED_LOCALES = ['zh-CN', 'en-US'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'zh-CN';

export const ADMIN_CATALOG_ERROR_CODES = [
  'REQUIRED',
  'TOO_LONG',
  'SLUG_FORMAT',
  'SLUG_TAKEN',
  'SLUG_DUPLICATE_IN_FILE',
  'IMAGE_URL',
  'INVALID_RARITY',
  'INVALID_TYPE',
  'SERIES_NOT_FOUND',
  'SERIES_HAS_CARDS',
  'CATEGORY_NOT_FOUND',
  'SUBSET_NOT_FOUND',
  /** Import: a key the importer does not read. Not silently dropped (CH-234). */
  'UNKNOWN_FIELD',
  /** Import: `releaseDate` is not a real `YYYY-MM-DD` day. */
  'INVALID_DATE',
  /** Import: the series would hold more than `SUBSETS_PER_SERIES_MAX` subsets. Row-level. */
  'TOO_MANY_SUBSETS',
  /** CH-214: delete refused while the news category still has articles. */
  'NEWS_CATEGORY_HAS_ARTICLES',
  /** CH-214: an article names a news category that does not exist. */
  'NEWS_CATEGORY_NOT_FOUND',
  'print_run_min',
  'too_big',
  'invalid_type',
  'slug_format',
  'parallel_name_required',
  'parallel_cross_series',
  'parallel_chain',
  'parallel_self',
  'parallel_has_children',
  'parallel_base_missing',
] as const;

export type AdminCatalogErrorCode = (typeof ADMIN_CATALOG_ERROR_CODES)[number];

/** Stable codes on `error.data.appCode`. One object, shared by the API and the web. */
export const APP_ERROR_CODES = {
  PARSE_ERROR: 'PARSE_ERROR',
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION: 'VALIDATION',
  INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  BAD_GATEWAY: 'BAD_GATEWAY',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  GATEWAY_TIMEOUT: 'GATEWAY_TIMEOUT',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_SUPPORTED: 'METHOD_NOT_SUPPORTED',
  TIMEOUT: 'TIMEOUT',
  CONFLICT: 'CONFLICT',
  PRECONDITION_FAILED: 'PRECONDITION_FAILED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  UNPROCESSABLE_CONTENT: 'UNPROCESSABLE_CONTENT',
  TOO_MANY_REQUESTS: 'TOO_MANY_REQUESTS',
  CLIENT_CLOSED_REQUEST: 'CLIENT_CLOSED_REQUEST',
  WRONG_PASSWORD: 'WRONG_PASSWORD',
  SAME_PASSWORD: 'SAME_PASSWORD',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  USER_BANNED: 'USER_BANNED',
  CANNOT_BAN_ADMIN: 'CANNOT_BAN_ADMIN',
  CANNOT_BAN_SELF: 'CANNOT_BAN_SELF',
  ALREADY_BANNED: 'ALREADY_BANNED',
  NOT_BANNED: 'NOT_BANNED',
  COMMENT_PARENT_GONE: 'COMMENT_PARENT_GONE',
  MAIL_NOT_CONFIGURED: 'MAIL_NOT_CONFIGURED',
  RESET_TOKEN_INVALID: 'RESET_TOKEN_INVALID',
  UPLOADS_NOT_CONFIGURED: 'UPLOADS_NOT_CONFIGURED',
  MINIAPP_NOT_CONFIGURED: 'MINIAPP_NOT_CONFIGURED',
  CONTENT_BLOCKED: 'CONTENT_BLOCKED',
  UNKNOWN: 'UNKNOWN',
} as const;

export type AppErrorCode = (typeof APP_ERROR_CODES)[keyof typeof APP_ERROR_CODES];

const APP_ERROR_CODE_VALUES: ReadonlySet<string> = new Set(Object.values(APP_ERROR_CODES));

export function isAppErrorCode(value: unknown): value is AppErrorCode {
  return typeof value === 'string' && APP_ERROR_CODE_VALUES.has(value);
}
