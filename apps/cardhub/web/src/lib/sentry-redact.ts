/**
 * CH-310 review: mail links carry a one-time token in the query
 * (`/reset-password?token=…`, `/verify-email?token=…`). Sentry copies the page
 * URL into `request.url` and navigation / fetch / xhr breadcrumbs, so the token
 * value is replaced before anything leaves the browser.
 */
const PARAM_SEPARATOR = /([?&#;])/;

/** Decodes %xx and + in a parameter name. A malformed % sequence is left as written. */
function decodeParamName(name: string): string {
  try {
    return decodeURIComponent(name.replace(/\+/g, '%20'));
  } catch {
    return name;
  }
}

function redactParam(param: string): string {
  const eq = param.indexOf('=');
  if (eq < 0) return param;
  const name = decodeParamName(param.slice(0, eq)).trim().toLowerCase();
  if (name !== 'token') return param;
  return param.slice(0, eq + 1) + '[Redacted]';
}

export function redactUrlTokens(value: string): string {
  // Odd parts are the separators kept by the split.
  return value
    .split(PARAM_SEPARATOR)
    .map((part, index) => (index % 2 === 1 ? part : redactParam(part)))
    .join('');
}

function redactDeep(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return redactUrlTokens(value);
  if (depth > 8 || typeof value !== 'object' || value === null) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) value[i] = redactDeep(value[i], depth + 1, seen);
    return value;
  }
  // Only plain data objects; DOM nodes, errors and class instances stay as they are.
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  for (const key of Object.keys(value)) {
    Reflect.set(value, key, redactDeep(Reflect.get(value, key), depth + 1, seen));
  }
  return value;
}

/** beforeSend / beforeSendTransaction: redact every URL-bearing string in the event. */
export function redactSentryEvent<T>(event: T): T {
  redactDeep(event, 0, new WeakSet());
  return event;
}

const URL_BREADCRUMB_CATEGORIES = new Set(['navigation', 'fetch', 'xhr']);

/** beforeBreadcrumb: navigation, fetch and xhr breadcrumbs carry from / to / url. */
export function redactSentryBreadcrumb<
  T extends { category?: string; data?: unknown; message?: string },
>(breadcrumb: T): T {
  if (breadcrumb.category === undefined || !URL_BREADCRUMB_CATEGORIES.has(breadcrumb.category)) {
    return breadcrumb;
  }
  if (breadcrumb.data !== undefined) redactDeep(breadcrumb.data, 0, new WeakSet());
  if (typeof breadcrumb.message === 'string')
    breadcrumb.message = redactUrlTokens(breadcrumb.message);
  return breadcrumb;
}
