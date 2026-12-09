import { readFileSync } from 'node:fs';
import path from 'node:path';
import { transformWithOxc, type Plugin } from 'vite';

/**
 * CH-255 A: emits /assets/early-start-<hash>.js and loads it from <head>
 * right after /config.js. The script modulepreloads the series and search
 * route chunks and starts the series page's first tRPC batch before the entry
 * module has downloaded. See src/early/early-start.ts.
 */

const EARLY_SOURCE = path.resolve(import.meta.dirname, '../src/early/early-start.ts');
const CONFIG_TAG = '<script src="/config.js"></script>';
const ROUTE_PAGES = {
  seriesDetail: path.join('src', 'pages', 'series-detail.tsx'),
  search: path.join('src', 'pages', 'search.tsx'),
} as const;

type ChunkInfo = {
  fileName: string;
  imports: readonly string[];
  isEntry: boolean;
  facadeModuleId: string | null;
};

function closure(start: readonly string[], chunks: ReadonlyMap<string, ChunkInfo>): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  const stack = [...start];
  while (stack.length > 0) {
    const name = stack.shift();
    if (name === undefined || seen.has(name)) continue;
    seen.add(name);
    order.push(name);
    stack.push(...(chunks.get(name)?.imports ?? []));
  }
  return order;
}

/** Route chunk plus its static imports, minus what the entry already preloads. */
export function routeAssets({
  chunks,
  page,
  base,
}: {
  chunks: ReadonlyMap<string, ChunkInfo>;
  page: string;
  base: string;
}): string[] {
  const entries = [...chunks.values()].filter((chunk) => chunk.isEntry).map((c) => c.fileName);
  const entryGraph = new Set(closure(entries, chunks));
  const route = [...chunks.values()].find((chunk) => chunk.facadeModuleId?.endsWith(page));
  if (!route) throw new Error(`early-start: no chunk for ${page}`);
  return closure([route.fileName], chunks)
    .filter((name) => !entryGraph.has(name))
    .map((name) => `${base}${name}`);
}

/** Turns the TypeScript module into a classic script that calls bootEarlyStart. */
export async function earlyScriptSource({
  routes,
  buildTimeTrpcUrl,
}: {
  routes: { seriesDetail: readonly string[]; search: readonly string[] };
  buildTimeTrpcUrl: string | null;
}): Promise<string> {
  const source = readFileSync(EARLY_SOURCE, 'utf8');
  const { code } = await transformWithOxc(source, EARLY_SOURCE, { lang: 'ts' });
  const body = code.replace(/^export (?=(?:async )?function |const |let )/gm, '');
  if (/^\s*(?:export|import)\b/m.test(body)) {
    throw new Error('early-start: src/early/early-start.ts must not import or re-export');
  }
  return [
    '(function () {',
    "'use strict';",
    body,
    `bootEarlyStart(window, ${JSON.stringify(routes)}, ${JSON.stringify(buildTimeTrpcUrl)});`,
    '})();',
    '',
  ].join('\n');
}

export function earlyStartPlugin(): Plugin {
  let base = '/';
  let buildTimeTrpcUrl: string | null = null;
  let earlyFileName: string | null = null;

  return {
    name: 'cardhub:early-start',
    apply: 'build',
    configResolved(config) {
      base = config.base;
      const url = config.env.VITE_TRPC_URL;
      buildTimeTrpcUrl = typeof url === 'string' && url.trim() ? url.trim() : null;
    },
    generateBundle: {
      order: 'pre',
      async handler(_options, bundle) {
        const chunks = new Map<string, ChunkInfo>();
        for (const item of Object.values(bundle)) {
          if (item.type !== 'chunk') continue;
          chunks.set(item.fileName, {
            fileName: item.fileName,
            imports: item.imports,
            isEntry: item.isEntry,
            facadeModuleId: item.facadeModuleId ?? null,
          });
        }
        const routes = {
          seriesDetail: routeAssets({ chunks, page: ROUTE_PAGES.seriesDetail, base }),
          search: routeAssets({ chunks, page: ROUTE_PAGES.search, base }),
        };
        const ref = this.emitFile({
          type: 'asset',
          name: 'early-start.js',
          source: await earlyScriptSource({ routes, buildTimeTrpcUrl }),
        });
        earlyFileName = this.getFileName(ref);
      },
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle) return html;
        if (!earlyFileName) throw new Error('early-start: script was not emitted');
        if (html.split(CONFIG_TAG).length !== 2) {
          throw new Error(`early-start: index.html must contain ${CONFIG_TAG} exactly once`);
        }
        return html.replace(
          CONFIG_TAG,
          `${CONFIG_TAG}\n    <script src="${base}${earlyFileName}"></script>`,
        );
      },
    },
  };
}
