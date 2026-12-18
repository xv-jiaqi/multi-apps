/**
 * The only Sentry exports the app uses. `import('@sentry/react')` keeps every
 * export of the package (Replay, Feedback, canvas: about 300 KB more), because a
 * dynamic import cannot be tree-shaken. Importing this module instead lets the
 * bundler drop what is not re-exported here.
 */
import type { Breadcrumb, ErrorEvent } from '@sentry/react';

export { init, captureException } from '@sentry/react';

const PRESIGN_PARAM = /[?&](X-Amz-[A-Za-z-]+|Signature|GoogleAccessId|X-Goog-Signature)=/i;
const URL_IN_TEXT = /https?:\/\/[^\s"'<>]+/gi;

/**
 * CH-208: a presigned upload URL carries its signature in the query string. Drop the
 * whole query of any URL that has one, so Sentry never receives the signature.
 */
export function redactPresignedUrls(text: string): string {
  return text.replace(URL_IN_TEXT, (url) => {
    const query = url.indexOf('?');
    return query !== -1 && PRESIGN_PARAM.test(url.slice(query))
      ? url.slice(0, query) + '?[redacted]'
      : url;
  });
}

function redactValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return redactPresignedUrls(value);
  if (depth >= 5 || typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map((item: unknown) => redactValue(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]: [string, unknown]) => [
      key,
      redactValue(item, depth + 1),
    ]),
  );
}

function redactRecord(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, redactValue(item)]));
}

export function redactBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  return {
    ...breadcrumb,
    ...(breadcrumb.message !== undefined
      ? { message: redactPresignedUrls(breadcrumb.message) }
      : {}),
    ...(breadcrumb.data !== undefined ? { data: redactRecord(breadcrumb.data) } : {}),
  };
}

export function redactEvent(event: ErrorEvent): ErrorEvent {
  return {
    ...event,
    ...(event.message !== undefined ? { message: redactPresignedUrls(event.message) } : {}),
    ...(event.request?.url !== undefined
      ? { request: { ...event.request, url: redactPresignedUrls(event.request.url) } }
      : {}),
    ...(event.breadcrumbs !== undefined
      ? { breadcrumbs: event.breadcrumbs.map(redactBreadcrumb) }
      : {}),
    ...(event.extra !== undefined ? { extra: redactRecord(event.extra) } : {}),
    ...(event.exception?.values !== undefined
      ? {
          exception: {
            ...event.exception,
            values: event.exception.values.map((value) =>
              value.value !== undefined
                ? { ...value, value: redactPresignedUrls(value.value) }
                : value,
            ),
          },
        }
      : {}),
  };
}
