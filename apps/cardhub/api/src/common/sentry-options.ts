import * as Sentry from '@sentry/node';
import type { Breadcrumb, ErrorEvent, NodeOptions } from '@sentry/node';
import { REDACTED_QUERY_KEYS } from './redacted-query-keys';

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

/**
 * Span and trace attributes the SDK names `http.*` or `url.*` (`http.target`,
 * `http.url`, `url.full`, `url.query`, whatever a later SDK adds) hold a URL
 * or a part of one. A query or fragment attribute is dropped, and any other
 * such string loses its query. Edits in place:
 * the event is ours until it is sent.
 */
function scrubAttributes(data: Record<string, unknown> | undefined): void {
  if (!data) return;
  for (const [key, value] of Object.entries(data)) {
    if (typeof value !== 'string') continue;
    if (!key.startsWith('http.') && !key.startsWith('url.') && key !== 'url') continue;
    // `http.query` is the bare query (`a=b`, no `?`): it is the query itself.
    if (key.endsWith('.query') || key.endsWith('.fragment')) {
      delete data[key];
      continue;
    }
    if (!value.includes('?')) continue;
    const stripped = withoutQuery(value);
    if (stripped === '') delete data[key];
    else data[key] = stripped;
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

/**
 * Last line of defence, applied to everything that leaves the process: any
 * string anywhere in an envelope that holds `<key>=<value>` for a name in
 * REDACTED_QUERY_KEYS (or `secret`, `access_token`) after `?`, `&`, `;`, an
 * encoded `?`/`&` or the start of the string has its value replaced. It does
 * not depend on which SDK field carried the URL, so a field added by a later
 * SDK is covered too.
 */
const SENSITIVE_KEYS = [...new Set([...REDACTED_QUERY_KEYS, 'secret', 'access_token'])];
const SENSITIVE_PARAM = new RegExp(
  `(^|[?&;]|%3[fF]|%26)(${SENSITIVE_KEYS.join('|')})(=|%3[dD])(?:(?!%26)[^&;\\s"'#])*`,
  'gi',
);

export function redactSensitiveParams(text: string): string {
  return redactSensitiveJsonFields(text.replace(SENSITIVE_PARAM, '$1$2$3REDACTED'));
}

/**
 * CH-310: tRPC POST bodies carry `token` and `newPassword` for
 * auth.verifyEmail and auth.resetPassword. Replace the string value of those
 * JSON fields wherever a serialized body appears, including when the JSON is
 * itself escaped inside another string.
 */
// A JSON key at any escaping depth: optional backslashes, a quote, the key, the same closer.
const SENSITIVE_JSON_KEY = /(\\*)(["'])(token|newPassword|password|email|currentPassword)\\*\2/gi;

function isJsonSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/**
 * Length of the JSON string value starting at `start` (the opening quote), escapes included, or null.
 * Only the same quote character as the opening one can close the value.
 */
function jsonStringValueLength(
  text: string,
  start: number,
  slashes: string,
  quote: string,
): number | null {
  let i = start + slashes.length + 1;
  while (i < text.length) {
    let run = 0;
    while (text[i + run] === '\\') run += 1;
    const quoteAt = i + run;
    if (text[quoteAt] === quote) {
      const period = 2 * (slashes.length + 1);
      if (run >= slashes.length && (run - slashes.length) % period === 0) {
        return quoteAt + 1 - start;
      }
    }
    i = quoteAt + 1;
  }
  return null;
}

/** Replaces the string values of the sensitive JSON fields listed in SENSITIVE_JSON_KEY, at any escaping depth. */
export function redactSensitiveJsonFields(text: string): string {
  let out = '';
  let cursor = 0;
  for (const match of text.matchAll(SENSITIVE_JSON_KEY)) {
    const keyStart = match.index;
    if (keyStart < cursor) continue;
    const slashes = match[1] ?? '';
    let i = keyStart + match[0].length;
    while (isJsonSpace(text[i])) i += 1;
    if (text[i] !== ':') continue;
    i += 1;
    while (isJsonSpace(text[i])) i += 1;
    const quoteAt = i + slashes.length;
    const opensWithSlashes = text.slice(i, quoteAt) === slashes;
    if (!opensWithSlashes || (text[quoteAt] !== '"' && text[quoteAt] !== "'")) continue;
    const length = jsonStringValueLength(text, i, slashes, text[quoteAt] ?? '"');
    if (length === null) continue;
    const closer = slashes + (text[quoteAt] ?? '"');
    out += text.slice(cursor, i) + closer + '[Redacted]' + closer;
    cursor = i + length;
  }
  return out + text.slice(cursor);
}

/** Object keys whose value is replaced wherever it appears in a Sentry envelope. */
const SENSITIVE_FIELD_NAMES: ReadonlySet<string> = new Set([
  'token',
  'newpassword',
  'password',
  'currentpassword',
  'email',
]);

/** Walks objects and arrays, redacts sensitive keys by name, and rewrites every string. Cycle-safe. */
export function redactDeep(root: unknown): void {
  const seen = new WeakSet<object>();
  const visit = (node: unknown): void => {
    if (typeof node !== 'object' || node === null || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach((item, index) => {
        if (typeof item === 'string') node[index] = redactSensitiveParams(item);
        else visit(item);
      });
      return;
    }
    if (ArrayBuffer.isView(node)) return;
    for (const [key, value] of Object.entries(node)) {
      if (SENSITIVE_FIELD_NAMES.has(key.toLowerCase()) && value !== null && value !== undefined) {
        Reflect.set(node, key, '[Redacted]');
        continue;
      }
      if (typeof value === 'string') Reflect.set(node, key, redactSensitiveParams(value));
      else visit(value);
    }
  };
  visit(root);
}

type TransportFactory = NonNullable<NodeOptions['transport']>;

function scrubbingTransport(base: TransportFactory): TransportFactory {
  return (options) => {
    const transport = base(options);
    return {
      ...transport,
      send: (envelope) => {
        redactDeep(envelope);
        return transport.send(envelope);
      },
    };
  };
}

export function sentryInitOptions(
  env: Readonly<Record<string, string | undefined>>,
  /** Where envelopes finally go. Tests replace the network transport. */
  baseTransport: TransportFactory = Sentry.makeNodeTransport,
): NodeOptions {
  return {
    transport: scrubbingTransport(baseTransport),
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
