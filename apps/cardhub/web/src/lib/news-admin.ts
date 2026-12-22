import { fieldErrorMessage, type Locale } from '@repo/shared';

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

/** tRPC error code (NOT_FOUND, FORBIDDEN, ...). */
export function trpcCode(error: unknown): string | undefined {
  const code = record(record(error)?.data)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** CH-214 catalog code from data.adminCatalogError.code (SLUG_TAKEN, NEWS_CATEGORY_*). */
export function newsAdminCode(error: unknown): string | undefined {
  const code = record(record(record(error)?.data)?.adminCatalogError)?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Field errors from the server's zod issues, as fixed copy only (never the
 * server text). The shared schema says body_too_long for every body; articles
 * allow 20000, so the article form passes a code map to news_body_too_long.
 */
export function serverFieldErrors(
  locale: Locale,
  error: unknown,
  fields: readonly string[],
  codeMap: Record<string, string> = {},
): Record<string, string> {
  const fieldErrors = record(record(record(record(error)?.data)?.zodError)?.fieldErrors);
  const out: Record<string, string> = {};
  if (!fieldErrors) return out;
  for (const field of fields) {
    const list = fieldErrors[field];
    const first = Array.isArray(list) ? list[0] : undefined;
    if (typeof first !== 'string') continue;
    out[field] = fieldErrorMessage(locale, codeMap[first] ?? first);
  }
  return out;
}
