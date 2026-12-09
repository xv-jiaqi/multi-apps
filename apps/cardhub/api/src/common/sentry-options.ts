import * as Sentry from '@sentry/node';
import type { Breadcrumb, NodeOptions } from '@sentry/node';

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
  };
}
