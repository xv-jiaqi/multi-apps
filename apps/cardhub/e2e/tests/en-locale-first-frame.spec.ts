import { expect, test, type Page, type Request } from '@playwright/test';

// Backlog item 14: the en-US copy is its own chunk. early-start preloads it for
// a stored en-US locale and the entry renders only once it is registered, so an
// English reader never sees Chinese UI copy, raw keys or an empty page, and a
// Chinese reader never downloads it.

const EN_US_CHUNK = /\/assets\/en-us-[A-Za-z0-9_-]+\.js$/;
const isEnUsChunk = (request: Request) => EN_US_CHUNK.test(request.url());

type Frame = { chrome: string; body: string };

declare global {
  interface Window {
    __enFrames?: Frame[];
  }
}

async function storeLocale(page: Page, locale: 'en-US' | 'zh-CN'): Promise<void> {
  await page.addInitScript((value) => {
    window.localStorage.setItem('cardhub:locale', value);
  }, locale);
}

/** Records site header/footer text and #root text after every DOM change, from the first one. */
async function recordFrames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const frames: Frame[] = [];
    window.__enFrames = frames;
    const chromeText = () =>
      [...document.querySelectorAll('header:not(main header), footer:not(main footer)')]
        .map((element) => {
          const copy = element.cloneNode(true);
          if (!(copy instanceof Element)) return '';
          // The way back to Chinese is labelled in Chinese on purpose.
          copy.querySelectorAll('[lang^="zh"]').forEach((node) => node.remove());
          copy.querySelectorAll('button').forEach((node) => {
            if (node.textContent?.trim() === '中') node.remove();
          });
          return copy.textContent ?? '';
        })
        .join(' ');
    new MutationObserver(() => {
      const root = document.getElementById('root');
      if (!root?.firstChild) return;
      frames.push({ chrome: chromeText(), body: root.textContent ?? '' });
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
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

const SITE_FOOTER = 'footer:not(main footer)';
const CJK = /[\u3400-\u9fff]/;
// A raw key renders as `<namespace>.<name>`, e.g. "nav.series".
const RAW_KEY =
  /\b(?:a11y|admin|auth|calendar|card|cards|error|footer|form|forum|home|me|meta|nav|notifications|search|series|trade)\.[a-z][A-Za-z0-9_.]*[A-Za-z0-9]/;

test.describe('en-US copy chunk (backlog 14)', () => {
  test('early-start requests the en-US copy before the entry runs', async ({ page }) => {
    await storeLocale(page, 'en-US');
    const release = await holdEntry(page);
    const chunkSeen = page.waitForRequest(isEnUsChunk);
    const navigation = page.goto('/search');
    await chunkSeen;
    release();
    await navigation;
    await expect(page.getByRole('link', { name: 'Series' }).first()).toBeVisible();
  });

  for (const path of ['/series/celestial-dawn', '/search?q=%E5%A4%A9%E7%A9%B9', '/']) {
    test(`every frame of ${path} is English, without raw keys`, async ({ page }) => {
      await storeLocale(page, 'en-US');
      await recordFrames(page);
      await page.goto(path);
      await expect(page.locator(SITE_FOOTER)).toContainText('Series');
      await page.waitForLoadState('networkidle');
      const frames = await page.evaluate(() => window.__enFrames ?? []);
      expect(frames.length).toBeGreaterThan(0);
      // The first frame that shows the site header and footer is already English.
      expect(frames.find((frame) => frame.chrome.trim() !== '')?.chrome).toContain('Series');
      expect(frames.filter((frame) => CJK.test(frame.chrome))).toEqual([]);
      expect(frames.map((frame) => RAW_KEY.exec(frame.body)?.[0]).filter(Boolean)).toEqual([]);
      await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
    });
  }

  test('a Chinese reader never downloads the en-US copy', async ({ page }) => {
    await storeLocale(page, 'zh-CN');
    const requested: string[] = [];
    page.on('request', (request) => {
      if (isEnUsChunk(request)) requested.push(request.url());
    });
    await page.goto('/search');
    await expect(page.getByRole('link', { name: '系列' }).first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(requested).toEqual([]);
  });

  test('switching to English from the footer shows English copy, never raw keys', async ({
    page,
  }) => {
    await storeLocale(page, 'zh-CN');
    await page.goto('/');
    await expect(page.locator(SITE_FOOTER)).toContainText('系列');
    await page.evaluate(() => {
      window.__enFrames = [];
      const frames = window.__enFrames;
      new MutationObserver(() => {
        frames.push({ chrome: '', body: document.getElementById('root')?.textContent ?? '' });
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    await page.locator(SITE_FOOTER).getByRole('button', { name: 'English' }).click();
    await expect(page.locator(SITE_FOOTER)).toContainText('Series');
    const frames = await page.evaluate(() => window.__enFrames ?? []);
    expect(frames.map((frame) => RAW_KEY.exec(frame.body)?.[0]).filter(Boolean)).toEqual([]);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  });
});
