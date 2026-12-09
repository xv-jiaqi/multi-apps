import { expect, test, type Page, type Request } from '@playwright/test';

// CH-255 A: /assets/early-start-*.js starts the route chunk and, on a plain
// series URL, the series batch before the entry module has even downloaded.
// Each test holds the entry module; anything requested while it is held was
// started by early-start, not by the app.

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
