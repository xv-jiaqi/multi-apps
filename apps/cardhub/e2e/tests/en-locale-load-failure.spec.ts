import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// Backlog item 27 (1), batch G: the en-US copy is its own chunk. After a deploy
// replaces it, an English reader's stored choice, or a switch to English, hits a
// failed chunk load. The page must fall back to (or stay in) Chinese, never show
// raw keys or the error page, and switch to English once the chunk loads again.

const EN_US_CHUNK = /\/assets\/en-us-[A-Za-z0-9_-]+\.js$/;

const SITE_FOOTER = 'footer:not(main footer)';
// A raw key renders as `<namespace>.<name>`, e.g. "home.hero.latest".
const RAW_KEY =
  /\b(?:a11y|admin|auth|calendar|card|cards|error|footer|form|forum|home|me|meta|nav|notifications|search|series|state|trade|welcome)\.[a-z][A-Za-z0-9_.]*[A-Za-z0-9]/g;

const ZH_TITLE = '欢迎来到 Cardhub';
const EN_TITLE = 'Welcome to Cardhub';
const ERROR_PAGE_TEXT = ['页面出错了', 'Something went wrong'];

async function storeLocale(page: Page, locale: 'en-US' | 'zh-CN'): Promise<void> {
  await page.addInitScript((value) => {
    window.localStorage.setItem('cardhub:locale', value);
  }, locale);
}

/** Aborts every en-US copy chunk request until unblocked. Returns the abort count. */
async function blockEnUsChunk(
  page: Page,
): Promise<{ count: () => number; unblock: () => Promise<void> }> {
  let aborted = 0;
  const handler = async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
    aborted += 1;
    await route.abort('failed');
  };
  await page.route(EN_US_CHUNK, handler);
  return {
    count: () => aborted,
    unblock: () => page.unroute(EN_US_CHUNK, handler),
  };
}

async function expectNoErrorPage(page: Page): Promise<void> {
  const text = await page.locator('body').innerText();
  for (const marker of ERROR_PAGE_TEXT) expect(text).not.toContain(marker);
  await expect(page.locator('#root')).not.toBeEmpty();
}

async function expectNoRawKeys(page: Page): Promise<void> {
  const text = await page.locator('body').innerText();
  expect(text.match(RAW_KEY) ?? []).toEqual([]);
}

async function attachScreenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const body = await page.screenshot({ fullPage: true });
  await testInfo.attach(name, { body, contentType: 'image/png' });
  // Also a file, so CI can upload the screenshots of passing runs as an artifact.
  const dir = testInfo.outputPath('screenshots');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name + '.png'), body);
}

test.describe('en-US copy chunk fails to load (backlog 27 i, batch G)', () => {
  test('a stored en-US reader sees the Chinese homepage, no raw keys, no error page', async ({
    page,
  }, testInfo) => {
    await storeLocale(page, 'en-US');
    const blocked = await blockEnUsChunk(page);

    const started = Date.now();
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(ZH_TITLE, { timeout: 3_000 });
    const elapsed = Date.now() - started;
    testInfo.annotations.push({ type: 'zh-h1-ms', description: String(elapsed) });

    expect(blocked.count()).toBeGreaterThan(0);
    await expectNoRawKeys(page);
    await expectNoErrorPage(page);
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await attachScreenshot(page, testInfo, 'stored-en-chunk-blocked');
  });

  test('the footer switch stays Chinese while the chunk is blocked, then switches to English', async ({
    page,
  }, testInfo) => {
    await storeLocale(page, 'zh-CN');
    const blocked = await blockEnUsChunk(page);
    await page.goto('/');
    const h1 = page.getByRole('heading', { level: 1 });
    await expect(h1).toHaveText(ZH_TITLE);
    const footer = page.locator(SITE_FOOTER);

    await footer.getByRole('button', { name: 'English' }).click();
    await expect.poll(() => blocked.count()).toBeGreaterThan(0);
    // Give a wrongly applied switch time to show before checking it did not.
    await page.waitForTimeout(500);
    await expect(h1).toHaveText(ZH_TITLE);
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(footer.getByRole('button', { name: 'English' })).toBeVisible();
    await expectNoRawKeys(page);
    await expectNoErrorPage(page);
    await attachScreenshot(page, testInfo, 'footer-switch-chunk-blocked');

    await blocked.unblock();
    const started = Date.now();
    await footer.getByRole('button', { name: 'English' }).click();
    await expect(h1).toHaveText(EN_TITLE, { timeout: 2_000 });
    const elapsed = Date.now() - started;
    testInfo.annotations.push({ type: 'en-switch-ms', description: String(elapsed) });
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
    await expectNoRawKeys(page);
    await attachScreenshot(page, testInfo, 'footer-switch-unblocked');
  });
});
