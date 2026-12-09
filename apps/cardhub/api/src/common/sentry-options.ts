import * as Sentry from '@sentry/node';
import type { Breadcrumb, ErrorEvent, NodeOptions } from '@sentry/node';

type TransactionEvent = Parameters<NonNullable<NodeOptions['beforeSendTransaction']>>[0];

/**
 * WeChat puts the AppSecret (`/cgi-bin/token?secret=`) and the access_token
 * (`?access_token=`) in the query string. The fetch integration would copy
 * that query into a breadcrumb (`http.query`) and a span, and both reach
 * Sentry with the next event (CH-254 review).
 */
const WECHAT_API_HOST = 'api.weixin.qq.com';

export function isWechatApiUrl(url: string): boolean {
  try {
    return new URL(url).hostname === WECHAT_API_HOST;
  } catch {
    return false;
  }
}

/** Second line of defence: drop the query and fragment of any WeChat API breadcrumb. */
export function scrubWechatBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  const data = breadcrumb.data;
  if (!data || typeof data.url !== 'string' || !isWechatApiUrl(data.url)) return breadcrumb;
  const url = new URL(data.url);
  url.search = '';
  url.hash = '';
  const rest = Object.fromEntries(
    Object.entries(data).filter(([key]) => key !== 'http.query' && key !== 'http.fragment'),
  );
  return { ...breadcrumb, data: { ...rest, url: url.toString() } };
}

function withoutQuery(url: string): string {
  const end = url.search(/[?#]/);
  return end < 0 ? url : url.slice(0, end);
}

const QUERY_ATTRIBUTES: ReadonlySet<string> = new Set([
  'url.query',
  'url.fragment',
  'http.query',
  'http.fragment',
  'query_string',
]);
const URL_ATTRIBUTES: ReadonlySet<string> = new Set(['url.full', 'http.url', 'url']);

/** Edits span attributes in place: the event is ours until it is sent. */
function scrubAttributes(data: Record<string, unknown> | undefined): void {
  if (!data) return;
  for (const [key, value] of Object.entries(data)) {
    if (QUERY_ATTRIBUTES.has(key)) delete data[key];
    else if (URL_ATTRIBUTES.has(key) && typeof value === 'string') data[key] = withoutQuery(value);
  }
}

/**
 * The HTTP server integration copies the request's URL and query string onto
 * every event captured while it is served. For the WeChat callback that is
 * the signed query (replayable for 300 s); for a tRPC GET it is `?input=`.
 * Neither is wanted in Sentry (CH-254 re-review).
 */
function scrubRequest<T extends ErrorEvent | TransactionEvent>(event: T): T {
  const request = event.request;
  if (!request) return event;
  const { query_string: _dropped, ...rest } = request;
  return {
    ...event,
    request: { ...rest, ...(typeof rest.url === 'string' ? { url: withoutQuery(rest.url) } : {}) },
  };
}

export function scrubErrorEvent(event: ErrorEvent): ErrorEvent {
  return scrubRequest(event);
}

export function scrubTransactionEvent(event: TransactionEvent): TransactionEvent {
  const scrubbed = scrubRequest(event);
  scrubAttributes(scrubbed.contexts?.trace?.data);
  for (const span of scrubbed.spans ?? []) scrubAttributes(span.data);
  return scrubbed;
}

export function sentryInitOptions(env: Readonly<Record<string, string | undefined>>): NodeOptions {
  return {
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT || env.NODE_ENV || 'development',
    release: env.GIT_SHA?.trim() || undefined,
    // Keep traces sampling conservative for the MVP — bump once paid tier
    // is in place.
    tracesSampleRate: Number(env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
    // Replaces the default NodeFetch integration (same name): no span and no
    // breadcrumb for calls to the WeChat API.
    integrations: [Sentry.nativeNodeFetchIntegration({ ignoreOutgoingRequests: isWechatApiUrl })],
    beforeBreadcrumb: scrubWechatBreadcrumb,
    beforeSend: scrubErrorEvent,
    beforeSendTransaction: scrubTransactionEvent,
  };
}
