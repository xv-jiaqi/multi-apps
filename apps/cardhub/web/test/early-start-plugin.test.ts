// @vitest-environment node
import { createHash } from 'node:crypto';
import { earlySeriesBatchUrl } from '../src/early/early-start';
import {
  TRPC_URL_META_TAG,
  earlyScriptSource,
  inlineEarlyStart,
  inlineScriptHashes,
  routeAssets,
} from '../vite-plugins/early-start';

type Chunk = {
  fileName: string;
  imports: string[];
  isEntry: boolean;
  facadeModuleId: string | null;
};

function graph(chunks: Chunk[]): Map<string, Chunk> {
  return new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
}

describe('routeAssets', () => {
  const chunks = graph([
    {
      fileName: 'assets/index-1.js',
      imports: ['assets/page-meta-2.js'],
      isEntry: true,
      facadeModuleId: '/w/src/main.tsx',
    },
    { fileName: 'assets/page-meta-2.js', imports: [], isEntry: false, facadeModuleId: null },
    {
      fileName: 'assets/series-detail-3.js',
      imports: ['assets/page-meta-2.js', 'assets/comments-4.js'],
      isEntry: false,
      facadeModuleId: '/w/src/pages/series-detail.tsx',
    },
    {
      fileName: 'assets/comments-4.js',
      imports: ['assets/mentions-5.js'],
      isEntry: false,
      facadeModuleId: null,
    },
    { fileName: 'assets/mentions-5.js', imports: [], isEntry: false, facadeModuleId: null },
  ]);

  it('lists the route chunk and its static imports the entry does not already load', () => {
    expect(routeAssets({ chunks, page: 'src/pages/series-detail.tsx', base: '/' })).toEqual([
      '/assets/series-detail-3.js',
      '/assets/comments-4.js',
      '/assets/mentions-5.js',
    ]);
  });

  it('finds the en-US copy chunk the shared i18n module imports on demand', () => {
    const withLocale = graph([
      ...chunks.values(),
      {
        fileName: 'assets/en-us-6.js',
        imports: [],
        isEntry: false,
        facadeModuleId: '/w/packages/shared/src/i18n/en-us.ts',
      },
    ]);
    expect(
      routeAssets({ chunks: withLocale, page: 'packages/shared/src/i18n/en-us.ts', base: '/' }),
    ).toEqual(['/assets/en-us-6.js']);
  });

  const windowsChunks = graph([
    {
      fileName: 'assets/index-1.js',
      imports: [],
      isEntry: true,
      facadeModuleId: 'C:\\w\\src\\main.tsx',
    },
    {
      fileName: 'assets/series-detail-3.js',
      imports: ['assets/comments-4.js'],
      isEntry: false,
      facadeModuleId: 'C:\\w\\src\\pages\\series-detail.tsx',
    },
    { fileName: 'assets/comments-4.js', imports: [], isEntry: false, facadeModuleId: null },
  ]);

  it('finds the route chunk when Windows module ids and the page use backslashes', () => {
    expect(
      routeAssets({
        chunks: windowsChunks,
        page: 'src\\pages\\series-detail.tsx',
        base: '/',
      }),
    ).toEqual(['/assets/series-detail-3.js', '/assets/comments-4.js']);
  });

  it('finds the route chunk when the page uses backslashes but module ids use forward slashes', () => {
    expect(routeAssets({ chunks, page: 'src\\pages\\series-detail.tsx', base: '/' })).toEqual([
      '/assets/series-detail-3.js',
      '/assets/comments-4.js',
      '/assets/mentions-5.js',
    ]);
  });

  it('finds the route chunk when module ids use backslashes but the page uses forward slashes', () => {
    expect(
      routeAssets({
        chunks: windowsChunks,
        page: 'src/pages/series-detail.tsx',
        base: '/',
      }),
    ).toEqual(['/assets/series-detail-3.js', '/assets/comments-4.js']);
  });

  it('finds the route chunk for POSIX module ids and page paths', () => {
    expect(routeAssets({ chunks, page: 'src/pages/series-detail.tsx', base: '/' })).toEqual([
      '/assets/series-detail-3.js',
      '/assets/comments-4.js',
      '/assets/mentions-5.js',
    ]);
  });

  it('does not match a different file whose name only ends with the page path', () => {
    const lookalike = graph([
      {
        fileName: 'assets/index-1.js',
        imports: [],
        isEntry: true,
        facadeModuleId: '/w/src/main.tsx',
      },
      {
        fileName: 'assets/lookalike.js',
        imports: [],
        isEntry: false,
        facadeModuleId: '/w/other-src/pages/series-detail.tsx',
      },
    ]);
    expect(() =>
      routeAssets({ chunks: lookalike, page: 'src/pages/series-detail.tsx', base: '/' }),
    ).toThrow('early-start: no chunk for src/pages/series-detail.tsx');
  });

  it('fails the build when a route page has no chunk', () => {
    expect(() => routeAssets({ chunks, page: 'src/pages/search.tsx', base: '/' })).toThrow(
      'early-start: no chunk for src/pages/search.tsx',
    );
  });
});

function runInFakeWindow(
  source: string,
  metaContent: string | null,
  storedLocale: string | null = null,
) {
  const preloaded: { rel: string; href: string; crossOrigin: string }[] = [];
  const fetched: unknown[][] = [];
  const fakeWindow = {
    location: { pathname: '/series/celestial-dawn', search: '' },
    localStorage: {
      getItem: (key: string) => (key === 'cardhub:locale' ? storedLocale : null),
    },
    performance: { now: () => 1 },
    fetch: (...args: unknown[]) => {
      fetched.push(args);
      return Promise.resolve(new Response('[]'));
    },
    document: {
      querySelector: (selector: string) =>
        selector === 'meta[name="cardhub-trpc-url"]' && metaContent !== null
          ? { getAttribute: (name: string) => (name === 'content' ? metaContent : null) }
          : null,
      createElement: () => ({ rel: '', href: '', crossOrigin: '' }),
      head: {
        appendChild: (link: { rel: string; href: string; crossOrigin: string }) => {
          preloaded.push({ ...link });
        },
      },
    },
  };
  // Same as the browser running the inline <script>: no module scope.
  new Function('window', source)(fakeWindow);
  return { preloaded, fetched, store: Reflect.get(fakeWindow, '__CARDHUB_EARLY__') };
}

describe('earlyScriptSource (inline, before config.js)', () => {
  const routes = {
    seriesDetail: ['/assets/series-detail-3.js'],
    search: ['/assets/search-6.js'],
    enUS: ['/assets/en-us-7.js'],
  };

  it('takes the API URL from the cardhub-trpc-url meta the entrypoint fills', async () => {
    const source = await earlyScriptSource({ routes, buildTimeTrpcUrl: null });
    const run = runInFakeWindow(source, 'https://api-staging.example.test/trpc');

    expect(run.preloaded).toEqual([
      { rel: 'modulepreload', href: '/assets/series-detail-3.js', crossOrigin: '' },
    ]);
    expect(run.fetched).toEqual([
      [
        earlySeriesBatchUrl('https://api-staging.example.test/trpc', 'celestial-dawn'),
        { method: 'GET' },
      ],
    ]);
  });

  it('falls back to the build-time URL, then /trpc, when the meta is empty', async () => {
    const withBuildUrl = await earlyScriptSource({
      routes,
      buildTimeTrpcUrl: 'https://api.example.test/trpc',
    });
    expect(runInFakeWindow(withBuildUrl, '').fetched[0]?.[0]).toBe(
      earlySeriesBatchUrl('https://api.example.test/trpc', 'celestial-dawn'),
    );
    const plain = await earlyScriptSource({ routes, buildTimeTrpcUrl: null });
    expect(runInFakeWindow(plain, null).fetched[0]?.[0]).toBe(
      earlySeriesBatchUrl('/trpc', 'celestial-dawn'),
    );
  });

  it('preloads the en-US copy chunk first when en-US is stored, and never for zh-CN', async () => {
    const source = await earlyScriptSource({ routes, buildTimeTrpcUrl: null });
    expect(runInFakeWindow(source, '', 'en-US').preloaded.map((link) => link.href)).toEqual([
      '/assets/en-us-7.js',
      '/assets/series-detail-3.js',
    ]);
    for (const stored of ['zh-CN', null]) {
      expect(runInFakeWindow(source, '', stored).preloaded.map((link) => link.href)).toEqual([
        '/assets/series-detail-3.js',
      ]);
    }
  });

  it('refuses route names that would end the inline script early', async () => {
    await expect(
      earlyScriptSource({
        routes: { seriesDetail: ['/assets/</script><script>x.js'], search: [], enUS: [] },
        buildTimeTrpcUrl: null,
      }),
    ).rejects.toThrow('inline script must not contain');
  });
});

describe('inlineEarlyStart and inlineScriptHashes', () => {
  const html = `<head>\n    ${TRPC_URL_META_TAG}\n    <script src="/theme-init.js"></script>\n</head>`;

  function sha256(text: string): string {
    return `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
  }

  it('puts the script right after the meta, before the blocking scripts', () => {
    const out = inlineEarlyStart({ html, script: 'boot($&)' });
    expect(out).toBe(
      `<head>\n    ${TRPC_URL_META_TAG}\n    <script>boot($&)</script>\n    <script src="/theme-init.js"></script>\n</head>`,
    );
  });

  it('fails the build when the meta is missing or repeated', () => {
    expect(() => inlineEarlyStart({ html: '<head></head>', script: 'x' })).toThrow('exactly once');
    expect(() =>
      inlineEarlyStart({ html: `${TRPC_URL_META_TAG}${TRPC_URL_META_TAG}`, script: 'x' }),
    ).toThrow('exactly once');
  });

  it('hashes the exact text of each inline script and skips external ones', () => {
    const out = inlineEarlyStart({ html, script: 'boot(1);\n' });
    expect(inlineScriptHashes(out)).toEqual([sha256('boot(1);\n')]);
  });

  it('changes the hash when the script changes', () => {
    const a = inlineScriptHashes(inlineEarlyStart({ html, script: 'boot(1);' }));
    const b = inlineScriptHashes(inlineEarlyStart({ html, script: 'boot(2);' }));
    expect(a).not.toEqual(b);
    expect(b).toEqual([sha256('boot(2);')]);
  });
});

describe('earlyScriptSource', () => {
  it('is a classic script that preloads the route and starts the series batch', async () => {
    const source = await earlyScriptSource({
      routes: {
        seriesDetail: ['/assets/series-detail-3.js'],
        search: ['/assets/search-6.js'],
        enUS: ['/assets/en-us-7.js'],
      },
      buildTimeTrpcUrl: 'https://api.example.test/trpc',
    });
    expect(source).not.toMatch(/^\s*(?:import|export)\b/m);

    const preloaded: { rel: string; href: string; crossOrigin: string }[] = [];
    const fetched: unknown[][] = [];
    const fakeWindow = {
      location: { pathname: '/series/celestial-dawn', search: '' },
      localStorage: { getItem: () => null },
      performance: { now: () => 1 },
      fetch: (...args: unknown[]) => {
        fetched.push(args);
        return Promise.resolve(new Response('[]'));
      },
      document: {
        querySelector: () => null,
        createElement: () => ({ rel: '', href: '', crossOrigin: '' }),
        head: {
          appendChild: (link: { rel: string; href: string; crossOrigin: string }) => {
            preloaded.push({ ...link });
          },
        },
      },
    };
    // Same as the browser running the inline <script>: no module scope.
    new Function('window', source)(fakeWindow);

    expect(preloaded).toEqual([
      { rel: 'modulepreload', href: '/assets/series-detail-3.js', crossOrigin: '' },
    ]);
    expect(fetched).toEqual([
      [earlySeriesBatchUrl('https://api.example.test/trpc', 'celestial-dawn'), { method: 'GET' }],
    ]);
    expect(Object.keys(Reflect.get(fakeWindow, '__CARDHUB_EARLY__'))).toEqual([
      earlySeriesBatchUrl('https://api.example.test/trpc', 'celestial-dawn'),
    ]);
  });
});
