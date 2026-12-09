// @vitest-environment node
import { earlySeriesBatchUrl } from '../src/early/early-start';
import { earlyScriptSource, routeAssets } from '../vite-plugins/early-start';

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

  it('fails the build when a route page has no chunk', () => {
    expect(() => routeAssets({ chunks, page: 'src/pages/search.tsx', base: '/' })).toThrow(
      'early-start: no chunk for src/pages/search.tsx',
    );
  });
});

describe('earlyScriptSource', () => {
  it('is a classic script that preloads the route and starts the series batch', async () => {
    const source = await earlyScriptSource({
      routes: { seriesDetail: ['/assets/series-detail-3.js'], search: ['/assets/search-6.js'] },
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
        createElement: () => ({ rel: '', href: '', crossOrigin: '' }),
        head: {
          appendChild: (link: { rel: string; href: string; crossOrigin: string }) => {
            preloaded.push({ ...link });
          },
        },
      },
    };
    // Same as the browser running /assets/early-start-*.js: no module scope.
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
