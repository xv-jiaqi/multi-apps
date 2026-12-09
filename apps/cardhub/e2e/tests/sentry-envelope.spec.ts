import { expect, test, type Page, type Request } from '@playwright/test';

// CH-255 B / AC8-6: Sentry is loaded in its own chunk, so an error that happens
// before it is in (or right after) must still reach the ingest endpoint within
// one second of being thrown. The ingest host is a fake one; requests to it are
// answered by the test and recorded.

const SENTRY_HOST = 'sentry.e2e.invalid';
const DSN = `https://publickey@${SENTRY_HOST}/42`;
const ENVELOPE_DEADLINE_MS = 1_000;

function isEnvelope(request: Request): boolean {
  const url = new URL(request.url());
  return url.hostname === SENTRY_HOST && url.pathname.endsWith('/envelope/');
}

async function withSentryConfig(page: Page): Promise<Request[]> {
  const envelopes: Request[] = [];
  await page.route('**/config.js', async (route) => {
    await route.fulfill({
      contentType: 'text/javascript',
      body: `window.__CARDHUB_CONFIG__ = { SENTRY_DSN: ${JSON.stringify(DSN)}, SENTRY_ENVIRONMENT: 'e2e', GIT_SHA: 'e2e-sha' };`,
    });
  });
  await page.route(`https://${SENTRY_HOST}/**`, async (route) => {
    if (isEnvelope(route.request())) envelopes.push(route.request());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: '{}',
    });
  });
  return envelopes;
}

/** Throws an uncaught error from a timer, like a bug in page code would. */
async function throwUncaught(page: Page, message: string): Promise<void> {
  await page.evaluate((text) => {
    window.setTimeout(() => {
      throw new Error(text);
    }, 0);
  }, message);
}

function bodyOf(request: Request): string {
  return request.postData() ?? '';
}

test.describe('CH-255 B Sentry envelope', () => {
  test('an error right after load is reported within 1 s', async ({ page }) => {
    const envelopes = await withSentryConfig(page);
    await page.goto('/');
    await expect(page.getByRole('banner')).toBeVisible();
    const thrownAt = Date.now();
    const sent = page.waitForRequest(
      (request) => isEnvelope(request) && bodyOf(request).includes('boom before idle'),
      { timeout: ENVELOPE_DEADLINE_MS },
    );
    await throwUncaught(page, 'boom before idle');
    await sent;
    expect(Date.now() - thrownAt).toBeLessThanOrEqual(ENVELOPE_DEADLINE_MS + 250);
    expect(envelopes.length).toBeGreaterThan(0);
  });

  test('an error after Sentry has loaded is reported within 1 s', async ({ page }) => {
    const envelopes = await withSentryConfig(page);
    await page.goto('/');
    await expect(page.getByRole('banner')).toBeVisible();
    // Trigger and wait for the first report so Sentry is certainly initialised.
    const first = page.waitForRequest(isEnvelope, { timeout: 5_000 });
    await throwUncaught(page, 'warm up');
    await first;
    const sent = page.waitForRequest(
      (request) => isEnvelope(request) && bodyOf(request).includes('boom after load'),
      { timeout: ENVELOPE_DEADLINE_MS },
    );
    await throwUncaught(page, 'boom after load');
    await sent;
    expect(envelopes.length).toBeGreaterThanOrEqual(2);
  });

  test('the envelope carries the environment and release from /config.js', async ({ page }) => {
    await withSentryConfig(page);
    await page.goto('/');
    const sent = page.waitForRequest(
      (request) => isEnvelope(request) && bodyOf(request).includes('boom tagged'),
      { timeout: 5_000 },
    );
    await throwUncaught(page, 'boom tagged');
    const body = bodyOf(await sent);
    expect(body).toContain('"environment":"e2e"');
    expect(body).toContain('"release":"e2e-sha"');
  });

  test('without a DSN nothing more is downloaded and no envelope is sent', async ({ page }) => {
    const scripts: string[] = [];
    const sentryRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes(SENTRY_HOST)) sentryRequests.push(request.url());
      if (/\/assets\/[^/]+\.js$/.test(request.url())) scripts.push(request.url());
    });
    await page.goto('/');
    await expect(page.getByRole('banner')).toBeVisible();
    await page.waitForLoadState('networkidle');
    const atLoad = [...scripts];
    await throwUncaught(page, 'boom without dsn');
    // Longer than the 2 s idle timeout, so a deferred Sentry load would show up.
    await page.waitForTimeout(2_500);
    expect(scripts).toEqual(atLoad);
    expect(sentryRequests).toEqual([]);
  });
});
