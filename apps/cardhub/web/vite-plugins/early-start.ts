import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { transformWithOxc, type Plugin } from 'vite';
import type { EarlyRouteAssets } from '../src/early/early-start';

/**
 * CH-255 A: inlines src/early/early-start.ts as a classic <script> right after
 * <meta name="cardhub-trpc-url"> at the top of <head>, so it runs before the
 * blocking /theme-init.js and /config.js. The script modulepreloads the series
 * and search route chunks and starts the series page's first tRPC batch before
 * the entry module has downloaded. See src/early/early-start.ts.
 *
 * CSP stays hash-only (no 'unsafe-inline'): the build writes the sha256 of
 * every inline script in the final index.html to dist/csp-script-hashes.txt.
 * Dockerfile.web moves that file out of the web root, and the entrypoint adds
 * its tokens to script-src.
 */

const EARLY_SOURCE = path.resolve(import.meta.dirname, '../src/early/early-start.ts');
export const TRPC_URL_META_TAG = '<meta name="cardhub-trpc-url" content="" />';
export const CSP_HASHES_FILE = 'csp-script-hashes.txt';
const ROUTE_PAGES = {
  seriesDetail: path.join('src', 'pages', 'series-detail.tsx'),
  search: path.join('src', 'pages', 'search.tsx'),
  // Dynamic import in packages/shared/src/i18n/lazy.ts.
  enUS: path.join('packages', 'shared', 'src', 'i18n', 'en-us.ts'),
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

/**
 * True when `moduleId` ends with `page`, compared segment by segment after
 * turning Windows backslashes into forward slashes. Segment comparison keeps
 * `other-src/pages/series-detail.tsx` from matching `src/pages/series-detail.tsx`.
 */
export function endsWithPathSegments(moduleId: string, page: string): boolean {
  const moduleSegments = moduleId.replace(/\\/g, '/').split('/').filter(Boolean);
  const pageSegments = page.replace(/\\/g, '/').split('/').filter(Boolean);
  if (pageSegments.length === 0 || pageSegments.length > moduleSegments.length) return false;
  const offset = moduleSegments.length - pageSegments.length;
  return pageSegments.every((segment, index) => moduleSegments[offset + index] === segment);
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
  const route = [...chunks.values()].find(
    (chunk) => chunk.facadeModuleId !== null && endsWithPathSegments(chunk.facadeModuleId, page),
  );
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
  routes: EarlyRouteAssets;
  buildTimeTrpcUrl: string | null;
}): Promise<string> {
  const source = readFileSync(EARLY_SOURCE, 'utf8');
  const { code } = await transformWithOxc(source, EARLY_SOURCE, { lang: 'ts' });
  const body = code.replace(/^export (?=(?:async )?function |const |let )/gm, '');
  if (/^\s*(?:export|import)\b/m.test(body)) {
    throw new Error('early-start: src/early/early-start.ts must not import or re-export');
  }
  const script = [
    '(function () {',
    "'use strict';",
    body,
    `bootEarlyStart(window, ${JSON.stringify(routes)}, ${JSON.stringify(buildTimeTrpcUrl)});`,
    '})();',
    '',
  ].join('\n');
  // The HTML tokenizer ends a script element at the first "<\/script"; "<!--"
  // switches it into the escaped state. Neither may appear in an inline script.
  if (/<\/script|<!--/i.test(script)) {
    throw new Error('early-start: inline script must not contain "</script" or "<!--"');
  }
  return script;
}

/** CSP source for one inline script: sha256 of its exact text, base64. */
export function cspHashSource(script: string): string {
  return `'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`;
}

const SCRIPT_ELEMENT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

/** CSP hash sources for every inline (no src) script element in the HTML, in order. */
export function inlineScriptHashes(html: string): string[] {
  return [...html.matchAll(SCRIPT_ELEMENT)]
    .filter((match) => !/\bsrc\s*=/i.test(match[1] ?? ''))
    .map((match) => cspHashSource(match[2] ?? ''));
}

/** Inserts the inline script right after the TRPC_URL meta, which must appear exactly once. */
export function inlineEarlyStart({ html, script }: { html: string; script: string }): string {
  if (html.split(TRPC_URL_META_TAG).length !== 2) {
    throw new Error(`early-start: index.html must contain ${TRPC_URL_META_TAG} exactly once`);
  }
  return html.replace(
    TRPC_URL_META_TAG,
    () => `${TRPC_URL_META_TAG}\n    <script>${script}</script>`,
  );
}

export function earlyStartPlugin(): Plugin[] {
  let base = '/';
  let buildTimeTrpcUrl: string | null = null;
  let earlyScript: string | null = null;

  const inline: Plugin = {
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
          enUS: routeAssets({ chunks, page: ROUTE_PAGES.enUS, base }),
        };
        earlyScript = await earlyScriptSource({ routes, buildTimeTrpcUrl });
      },
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle) return html;
        if (earlyScript === null) throw new Error('early-start: script was not generated');
        return inlineEarlyStart({ html, script: earlyScript });
      },
    },
  };

  // Hashes come from the final index.html, so any inline script, ours or not,
  // is either listed for CSP or blocked in the browser.
  const hashes: Plugin = {
    name: 'cardhub:csp-script-hashes',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const index = bundle['index.html'];
        if (index?.type !== 'asset' || typeof index.source !== 'string') {
          throw new Error('early-start: index.html is missing from the bundle');
        }
        const sources = inlineScriptHashes(index.source);
        if (earlyScript === null || !sources.includes(cspHashSource(earlyScript))) {
          throw new Error('early-start: the inline script is missing from index.html');
        }
        this.emitFile({
          type: 'asset',
          fileName: CSP_HASHES_FILE,
          source: `${sources.join(' ')}\n`,
        });
      },
    },
  };

  return [inline, hashes];
}
