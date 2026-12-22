import { createTRPCClient, httpBatchLink } from '@trpc/client';
import type { AppRouter } from '@repo/trpc-contract';
import {
  EARLY_LAZY_LOCALE,
  EARLY_LOCALE_KEY,
  EARLY_SERIES_PAGE_SIZE,
  EARLY_SESSION_KEY,
  bootEarlyStart,
  earlySeriesBatchUrl,
  matchEarlyRoute,
  runEarlyStart,
  type EarlyEnv,
  type EarlyRouteAssets,
} from './early-start';
import { seriesCardListInput, seriesDetailInput } from '../lib/series-detail-queries';
import { parseSeriesListParams, SERIES_LIST_PAGE_SIZE } from '../lib/series-list-params';
import { LOCALE_KEY, SESSION_KEY } from '../stores/root-store';

const ROUTES: EarlyRouteAssets = {
  seriesDetail: ['/assets/series-detail-a.js', '/assets/comment-section-b.js'],
  search: ['/assets/search-c.js'],
  enUS: ['/assets/en-us-d.js'],
};

/** URLs the real tRPC client sends for SeriesDetailPrefetch's two prefetches. */
async function urlFromTrpcClient(trpcUrl: string, slug: string): Promise<string[]> {
  const urls: string[] = [];
  const client = createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url: trpcUrl,
        fetch: async (input) => {
          urls.push(String(input));
          return new Response(
            JSON.stringify([{ result: { data: null } }, { result: { data: null } }]),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          );
        },
      }),
    ],
  });
  const { state } = parseSeriesListParams(new URLSearchParams(''), null);
  await Promise.all([
    client.series.bySlug.query(seriesDetailInput(slug)),
    client.cards.listBySeries.query(seriesCardListInput(slug, state)),
  ]);
  return urls;
}

function env(overrides: Partial<EarlyEnv> = {}) {
  const fetched: string[] = [];
  const preloaded: string[] = [];
  const base: EarlyEnv = {
    pathname: '/series/ptcg-sc-csv10',
    search: '',
    trpcUrl: 'https://api.example.test/trpc',
    hasSession: false,
    storedLocale: null,
    isTauri: false,
    store: {},
    now: () => 42,
    fetch: (url) => {
      fetched.push(url);
      return Promise.resolve(new Response('[]'));
    },
    preload: (href) => {
      preloaded.push(href);
    },
  };
  return { value: { ...base, ...overrides }, fetched, preloaded };
}

describe('early-start copies of app values', () => {
  it('uses the session key and series page size the app uses', () => {
    expect(EARLY_SESSION_KEY).toBe(SESSION_KEY);
    expect(EARLY_SERIES_PAGE_SIZE).toBe(SERIES_LIST_PAGE_SIZE);
  });

  it('uses the locale key the app stores and the one locale the entry does not bundle', async () => {
    expect(EARLY_LOCALE_KEY).toBe(LOCALE_KEY);
    const { DEFAULT_LOCALE, SUPPORTED_LOCALES } = await import('@repo/shared');
    expect(SUPPORTED_LOCALES.filter((locale) => locale !== DEFAULT_LOCALE)).toEqual([
      EARLY_LAZY_LOCALE,
    ]);
  });

  it.each(['ptcg-sc-csv10', 'celestial-dawn', '共逐荣光 2026'])(
    'builds the same batch URL as the tRPC client for %s',
    async (slug) => {
      const trpcUrl = 'https://api.example.test/trpc';
      expect(await urlFromTrpcClient(trpcUrl, slug)).toEqual([earlySeriesBatchUrl(trpcUrl, slug)]);
    },
  );
});

describe('matchEarlyRoute', () => {
  it('reads the decoded series slug and whether a query string is present', () => {
    expect(matchEarlyRoute('/series/ptcg-sc-csv10', '')).toEqual({
      kind: 'series',
      slug: 'ptcg-sc-csv10',
      hasSearch: false,
    });
    expect(matchEarlyRoute('/series/a%20b/', '?page=2')).toEqual({
      kind: 'series',
      slug: 'a b',
      hasSearch: true,
    });
    expect(matchEarlyRoute('/search', '?q=x')).toEqual({ kind: 'search' });
  });

  it('ignores other pages and malformed slugs', () => {
    for (const pathname of [
      '/',
      '/series',
      '/series/',
      '/series/a/b',
      '/cards/x',
      '/series/%E0%A4%A',
    ]) {
      expect(matchEarlyRoute(pathname, '')).toEqual({ kind: 'other' });
    }
  });
});

describe('runEarlyStart', () => {
  it('preloads the series chunks and starts the batch once on a plain series URL', () => {
    const { value, fetched, preloaded } = env();
    runEarlyStart(value, ROUTES);
    const url = earlySeriesBatchUrl(value.trpcUrl, 'ptcg-sc-csv10');
    expect(preloaded).toEqual(ROUTES.seriesDetail);
    expect(fetched).toEqual([url]);
    expect(Object.keys(value.store)).toEqual([url]);
    expect(value.store[url]?.startedAt).toBe(42);
  });

  it('only preloads when the URL has a query string or a session is stored', () => {
    for (const overrides of [{ search: '?sort=name' }, { hasSession: true }]) {
      const { value, fetched, preloaded } = env(overrides);
      runEarlyStart(value, ROUTES);
      expect(preloaded).toEqual(ROUTES.seriesDetail);
      expect(fetched).toEqual([]);
      expect(value.store).toEqual({});
    }
  });

  it('preloads the search chunk on /search and sends no request', () => {
    const { value, fetched, preloaded } = env({ pathname: '/search', search: '?q=皮卡丘' });
    runEarlyStart(value, ROUTES);
    expect(preloaded).toEqual(ROUTES.search);
    expect(fetched).toEqual([]);
  });

  it('preloads the en-US copy before the route chunk when en-US is stored', () => {
    const series = env({ storedLocale: 'en-US' });
    runEarlyStart(series.value, ROUTES);
    expect(series.preloaded).toEqual([...ROUTES.enUS, ...ROUTES.seriesDetail]);
    const home = env({ pathname: '/', storedLocale: 'en-US' });
    runEarlyStart(home.value, ROUTES);
    expect(home.preloaded).toEqual(ROUTES.enUS);
    const chinese = env({ pathname: '/', storedLocale: 'zh-CN' });
    runEarlyStart(chinese.value, ROUTES);
    expect(chinese.preloaded).toEqual([]);
  });

  it('does nothing on other pages and inside Tauri', () => {
    for (const overrides of [{ pathname: '/' }, { isTauri: true, storedLocale: 'en-US' }]) {
      const { value, fetched, preloaded } = env(overrides);
      runEarlyStart(value, ROUTES);
      expect(preloaded).toEqual([]);
      expect(fetched).toEqual([]);
    }
  });
});

describe('bootEarlyStart', () => {
  afterEach(() => {
    document.head.querySelectorAll('link[rel="modulepreload"]').forEach((node) => node.remove());
    delete window.__CARDHUB_EARLY__;
    delete window.__CARDHUB_CONFIG__;
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('adds modulepreload links and stores the request under the config TRPC_URL', () => {
    window.history.replaceState(null, '', '/series/celestial-dawn');
    window.__CARDHUB_CONFIG__ = { TRPC_URL: 'https://api.example.test/trpc' };
    const fetchSpy = vi.spyOn(window, 'fetch').mockResolvedValue(new Response('[]'));
    bootEarlyStart(window, ROUTES, null);
    const links = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')];
    expect(links.map((link) => new URL(link.href).pathname)).toEqual([...ROUTES.seriesDetail]);
    expect(links.every((link) => link.crossOrigin === '')).toBe(true);
    const url = earlySeriesBatchUrl('https://api.example.test/trpc', 'celestial-dawn');
    expect(fetchSpy).toHaveBeenCalledWith(url, { method: 'GET' });
    expect(Object.keys(window.__CARDHUB_EARLY__ ?? {})).toEqual([url]);
  });

  it('falls back to the build-time URL, then /trpc, and skips the request when signed in', () => {
    window.history.replaceState(null, '', '/series/celestial-dawn');
    const fetchSpy = vi.spyOn(window, 'fetch').mockResolvedValue(new Response('[]'));
    bootEarlyStart(window, ROUTES, 'https://build.example.test/trpc');
    expect(fetchSpy).toHaveBeenLastCalledWith(
      earlySeriesBatchUrl('https://build.example.test/trpc', 'celestial-dawn'),
      { method: 'GET' },
    );
    bootEarlyStart(window, ROUTES, null);
    expect(fetchSpy).toHaveBeenLastCalledWith(earlySeriesBatchUrl('/trpc', 'celestial-dawn'), {
      method: 'GET',
    });
    window.localStorage.setItem(SESSION_KEY, '{"token":"t","user":{"id":"u","username":"x"}}');
    fetchSpy.mockClear();
    bootEarlyStart(window, ROUTES, null);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reads the stored locale and preloads the en-US copy', () => {
    window.localStorage.setItem(LOCALE_KEY, 'en-US');
    bootEarlyStart(window, ROUTES, null);
    const links = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')];
    expect(links.map((link) => new URL(link.href).pathname)).toEqual([...ROUTES.enUS]);
  });

  it('never throws when fetch throws synchronously', () => {
    window.history.replaceState(null, '', '/series/celestial-dawn');
    vi.spyOn(window, 'fetch').mockImplementation(() => {
      throw new TypeError('blocked');
    });
    expect(() => bootEarlyStart(window, ROUTES, null)).not.toThrow();
  });
});
