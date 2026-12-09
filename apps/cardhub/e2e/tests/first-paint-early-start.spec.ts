import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page, type Request } from '@playwright/test';
import { webDir } from '../harness';

// CH-255 A: the inline early-start script at the top of <head> starts the route
// chunk and, on a plain series URL, the series batch before the entry module
// has even downloaded. Each test holds the entry module; anything requested
// while it is held was started by early-start, not by the app.

const SERIES_BATCH = 'series.bySlug,cards.listBySeries';

function isSeriesBatch(request: Request): boolean {
  return decodeURIComponent(new URL(request.url()).pathname).endsWith(SERIES_BATCH);
}

function routeChunk(prefix: string): (request: Request) => boolean {
  return (request) => new RegExp(`/assets/${prefix}-[A-Za-z0-9_-]+\\.js$`).test(request.url());
}

async function holdEntry(page: Page): Promise<() => void> {
  let release = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = () => {
      resolve();
    };
  });
  await page.route(/\/assets\/index-[A-Za-z0-9_-]+\.js$/, async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

function countRequests(page: Page, match: (request: Request) => boolean): () => number {
  let count = 0;
  page.on('request', (request) => {
    if (match(request)) count += 1;
  });
  return () => count;
}

test.describe('CH-255 early start', () => {
  test('series page: batch and route chunk start before the entry, and the batch is sent once', async ({
    page,
  }) => {
    const release = await holdEntry(page);
    const batches = countRequests(page, isSeriesBatch);
    const batchSeen = page.waitForRequest(isSeriesBatch);
    const chunkSeen = page.waitForRequest(routeChunk('series-detail'));
    const navigation = page.goto('/series/celestial-dawn');
    await Promise.all([batchSeen, chunkSeen]);
    release();
    await navigation;
    await expect(page.getByRole('heading', { level: 1, name: '天穹黎明' })).toBeVisible();
    expect(batches()).toBe(1);
  });

  test('search page: the search chunk starts before the entry', async ({ page }) => {
    const release = await holdEntry(page);
    const chunkSeen = page.waitForRequest(routeChunk('search'));
    const navigation = page.goto('/search?q=%E5%A4%A9%E7%A9%B9');
    await chunkSeen;
    release();
    await navigation;
    await expect(page.getByRole('searchbox').first()).toBeVisible();
  });

  test('a 500 on the early batch is retried by the app and the page recovers', async ({ page }) => {
    let failed = false;
    await page.route(
      (url) => decodeURIComponent(url.pathname).endsWith(SERIES_BATCH),
      async (route) => {
        if (failed) {
          await route.continue();
          return;
        }
        failed = true;
        const error = (path: string) => ({
          error: {
            message: 'Internal Server Error',
            code: -32603,
            data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500, path },
          },
        });
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify([error('series.bySlug'), error('cards.listBySeries')]),
        });
      },
    );
    await page.goto('/series/celestial-dawn');
    await expect(page.getByRole('heading', { level: 1, name: '天穹黎明' })).toBeVisible();
    expect(failed).toBe(true);
    await expect(page.getByText('Internal Server Error')).toHaveCount(0);
  });

  test('an unknown slug gets one request and the not-found state', async ({ page }) => {
    const batches = countRequests(page, isSeriesBatch);
    await page.goto('/series/no-such-series-ch255');
    await expect(page.getByText('内容不存在', { exact: true })).toBeVisible();
    expect(batches()).toBe(1);
  });
});

// vite preview sends no CSP. These tests add the production script-src
// ('self' plus the build's csp-script-hashes.txt, never 'unsafe-inline') to the
// document response, the same way the web container's entrypoint does.
const CSP_HASHES = readFileSync(path.join(webDir, 'dist', 'csp-script-hashes.txt'), 'utf8').trim();

function policy(scriptHashes: string): string {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    `script-src 'self' ${scriptHashes}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
  ].join('; ');
}

async function serveWithCsp(page: Page, scriptHashes: string): Promise<{ html: () => string }> {
  let html = '';
  await page.route(
    (url) => url.pathname.startsWith('/series/') || url.pathname === '/search',
    async (route) => {
      if (route.request().resourceType() !== 'document') {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      html = await response.text();
      await route.fulfill({
        response,
        body: html,
        headers: { ...response.headers(), 'content-security-policy': policy(scriptHashes) },
      });
    },
  );
  return { html: () => html };
}

async function collectViolations(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    Reflect.set(window, '__cspViolations', seen);
    document.addEventListener('securitypolicyviolation', (event) => {
      seen.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('Content Security Policy')) {
      consoleErrors.push(message.text());
    }
  });
  return async () => [
    ...(await page.evaluate(() => {
      const seen: unknown = Reflect.get(window, '__cspViolations');
      return Array.isArray(seen) ? seen.map(String) : [];
    })),
    ...consoleErrors,
  ];
}

function inlineHashes(html: string): string[] {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
    .filter((match) => !/\bsrc\s*=/i.test(match[1] ?? ''))
    .map(
      (match) =>
        `'sha256-${createHash('sha256')
          .update(match[2] ?? '', 'utf8')
          .digest('base64')}'`,
    );
}

test.describe('CH-255 early start under a hash-only CSP', () => {
  test('the built hash matches the inline script, and it runs with no CSP violation', async ({
    page,
  }) => {
    expect(CSP_HASHES).not.toContain('unsafe-inline');
    const violations = await collectViolations(page);
    const served = await serveWithCsp(page, CSP_HASHES);
    const release = await holdEntry(page);
    const batches = countRequests(page, isSeriesBatch);
    const batchSeen = page.waitForRequest(isSeriesBatch);
    const chunkSeen = page.waitForRequest(routeChunk('series-detail'));
    const navigation = page.goto('/series/celestial-dawn');
    await Promise.all([batchSeen, chunkSeen]);
    release();
    await navigation;
    await expect(page.getByRole('heading', { level: 1, name: '天穹黎明' })).toBeVisible();

    expect(inlineHashes(served.html())).toEqual(CSP_HASHES.split(/\s+/));
    expect(batches()).toBe(1);
    expect(await violations()).toEqual([]);
  });

  test('a stale hash is reported as a violation and the app still loads', async ({ page }) => {
    const violations = await collectViolations(page);
    await serveWithCsp(page, "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='");
    const batches = countRequests(page, isSeriesBatch);
    await page.goto('/series/celestial-dawn');
    await expect(page.getByRole('heading', { level: 1, name: '天穹黎明' })).toBeVisible();

    expect((await violations()).some((line) => line.startsWith('script-src'))).toBe(true);
    // Blocked early-start means the app makes the one request itself.
    expect(batches()).toBe(1);
  });
});
