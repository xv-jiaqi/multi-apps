/**
 * CH-255 A: start the series page's data request and the route chunk download
 * before the entry module runs. For a stored en-US locale, also start the
 * en-US copy chunk the entry waits for before its first render.
 *
 * The Vite plugin inlines this as a classic <script> at the top of <head>,
 * before /theme-init.js and /config.js. Those two are blocking external
 * scripts, so anything after them waits one round trip; the inline script
 * runs as soon as the HTML is parsed. CSP allows it by its sha256 hash, which
 * the build writes next to the bundle (see vite-plugins/early-start.ts).
 *
 * config.js has not run yet at that point, so the API URL comes from
 * <meta name="cardhub-trpc-url">, which the web container's entrypoint fills
 * from the same TRPC_URL it writes into config.js.
 *
 * This module must stay self-contained: no imports. The Vite plugin strips the
 * `export` keywords, wraps the code in an IIFE and calls `bootEarlyStart` with
 * the route chunk list it read from the bundle. The constants below copy
 * values from the app; early-start.test.ts fails when they drift.
 */

/** Same-origin asset paths (`/assets/…`) to modulepreload per route, and for en-US readers. */
export type EarlyRouteAssets = {
  seriesDetail: readonly string[];
  search: readonly string[];
  /** The en-US copy chunk (packages/shared/src/i18n/en-us.ts). */
  enUS: readonly string[];
};

export type EarlyEntry = { promise: Promise<Response>; startedAt: number };

/** Early responses keyed by the exact tRPC URL; each one is taken at most once. */
export type EarlyStore = Record<string, EarlyEntry>;

export type EarlyRoute =
  | { kind: 'series'; slug: string; hasSearch: boolean }
  | { kind: 'search' }
  | { kind: 'other' };

export type EarlyEnv = {
  pathname: string;
  search: string;
  /** Resolved the same way as `cardhubTrpcUrl()` for the web build. */
  trpcUrl: string;
  hasSession: boolean;
  /** Raw value under `EARLY_LOCALE_KEY`, or null. */
  storedLocale: string | null;
  isTauri: boolean;
  store: EarlyStore;
  now: () => number;
  fetch: (url: string) => Promise<Response>;
  preload: (href: string) => void;
};

/** <meta name> the web entrypoint fills with TRPC_URL (docker-entrypoint.d). */
export const EARLY_TRPC_URL_META = 'cardhub-trpc-url';
/** Copy of `SESSION_KEY` in stores/root-store.ts. */
export const EARLY_SESSION_KEY = 'cardhub:session';
/** Copy of `LOCALE_KEY` in stores/root-store.ts. */
export const EARLY_LOCALE_KEY = 'cardhub:locale';
/** The only locale whose copy is not in the entry. */
export const EARLY_LAZY_LOCALE = 'en-US';
/** Copy of `SERIES_LIST_PAGE_SIZE` in lib/series-list-params.ts. */
export const EARLY_SERIES_PAGE_SIZE = 60;
const SERIES_PATH = /^\/series\/([^/]+)\/?$/;

export function matchEarlyRoute(pathname: string, search: string): EarlyRoute {
  if (pathname === '/search' || pathname === '/search/') return { kind: 'search' };
  const match = SERIES_PATH.exec(pathname);
  const segment = match?.[1];
  if (segment === undefined) return { kind: 'other' };
  let slug: string;
  try {
    slug = decodeURIComponent(segment);
  } catch {
    return { kind: 'other' };
  }
  if (slug.length === 0) return { kind: 'other' };
  return { kind: 'series', slug, hasSearch: search.length > 1 };
}

/**
 * The URL tRPC's httpBatchLink builds when SeriesDetailPrefetch asks for
 * `series.bySlug` and `cards.listBySeries` on a series URL without a query
 * string. early-start.test.ts compares it with a real tRPC client.
 */
export function earlySeriesBatchUrl(trpcUrl: string, slug: string): string {
  const input = {
    0: { slug, includeCards: false },
    1: { seriesSlug: slug, page: 1, pageSize: EARLY_SERIES_PAGE_SIZE },
  };
  return `${trpcUrl}/series.bySlug,cards.listBySeries?batch=1&input=${encodeURIComponent(JSON.stringify(input))}`;
}

export function runEarlyStart(env: EarlyEnv, routes: EarlyRouteAssets): void {
  if (env.isTauri) return;
  // Every page renders only after this chunk arrives, so it goes first.
  if (env.storedLocale === EARLY_LAZY_LOCALE) routes.enUS.forEach(env.preload);
  const route = matchEarlyRoute(env.pathname, env.search);
  switch (route.kind) {
    case 'search':
      routes.search.forEach(env.preload);
      return;
    case 'series': {
      routes.seriesDetail.forEach(env.preload);
      // A query string changes the list input (filters, page, sort); signed-in
      // requests carry a bearer header. Both keep the normal path.
      if (route.hasSearch || env.hasSession) return;
      const url = earlySeriesBatchUrl(env.trpcUrl, route.slug);
      const promise = env.fetch(url);
      // Mark it handled: if the app never asks for it, a network error must not
      // surface as an unhandled rejection. The app still sees the rejection.
      promise.catch(() => undefined);
      env.store[url] = { promise, startedAt: env.now() };
      return;
    }
    case 'other':
      return;
    default: {
      const exhaustive: never = route;
      return exhaustive;
    }
  }
}

function readHasSession(win: Window): boolean {
  try {
    return win.localStorage.getItem(EARLY_SESSION_KEY) !== null;
  } catch {
    return false;
  }
}

function readStoredLocale(win: Window): string | null {
  try {
    return win.localStorage.getItem(EARLY_LOCALE_KEY);
  } catch {
    return null;
  }
}

function readMetaTrpcUrl(win: Window): string | null {
  return (
    win.document.querySelector(`meta[name="${EARLY_TRPC_URL_META}"]`)?.getAttribute('content') ??
    null
  );
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Called once by the generated script. Never throws: the page must load without it. */
export function bootEarlyStart(
  win: Window,
  routes: EarlyRouteAssets,
  buildTimeTrpcUrl: string | null,
): void {
  try {
    const store: EarlyStore = {};
    win.__CARDHUB_EARLY__ = store;
    runEarlyStart(
      {
        pathname: win.location.pathname,
        search: win.location.search,
        // Same order as cardhubTrpcUrl(): the meta carries config.js's TRPC_URL.
        trpcUrl:
          nonEmpty(readMetaTrpcUrl(win)) ??
          nonEmpty(win.__CARDHUB_CONFIG__?.TRPC_URL) ??
          nonEmpty(buildTimeTrpcUrl) ??
          '/trpc',
        hasSession: readHasSession(win),
        storedLocale: readStoredLocale(win),
        isTauri: '__TAURI_INTERNALS__' in win,
        store,
        now: () => win.performance.now(),
        fetch: (url) => win.fetch(url, { method: 'GET' }),
        preload: (href) => {
          const link = win.document.createElement('link');
          link.rel = 'modulepreload';
          link.crossOrigin = '';
          link.href = href;
          win.document.head.appendChild(link);
        },
      },
      routes,
    );
  } catch {
    // The entry module still makes every request itself.
  }
}
