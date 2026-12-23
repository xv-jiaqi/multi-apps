import { expect, test, type Page } from '@playwright/test';

// Backlog item 14 moved the language switch behind loading the en-US copy.
// These checks pin what a reader sees and can do around a switch: the page in
// the new language, <html lang>, the stored choice, focus on the button that
// was used, and the choice surviving a reload and a client-side navigation.
// The same file passes on main 7596c862 (before the change).

type Locale = 'zh-CN' | 'en-US';

const COPY = {
  'zh-CN': { series: '系列', headerSwitch: 'EN，切换到英文', footerSwitch: 'English' },
  'en-US': { series: 'Series', headerSwitch: '中, Switch to Chinese', footerSwitch: '中文' },
} as const;

const SITE_HEADER = 'header:not(main header)';
const SITE_FOOTER = 'footer:not(main footer)';

async function storeLocale(page: Page, locale: Locale): Promise<void> {
  await page.addInitScript((value) => {
    if (window.localStorage.getItem('cardhub:locale') === null) {
      window.localStorage.setItem('cardhub:locale', value);
    }
  }, locale);
}

async function expectLocale(page: Page, locale: Locale): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  await expect(page.locator(SITE_HEADER)).toContainText(COPY[locale].series);
  await expect(page.locator(SITE_FOOTER)).toContainText(COPY[locale].footerSwitch);
  expect(await page.evaluate(() => window.localStorage.getItem('cardhub:locale'))).toBe(locale);
}

/** The switch keeps focus; after the switch its label is the other language's. */
async function switchHasFocus(page: Page, scope: string): Promise<boolean> {
  return page.evaluate(
    ([selector, labels]) => {
      const active = document.activeElement;
      return (
        active instanceof HTMLButtonElement &&
        active.closest(selector) !== null &&
        (labels as readonly string[]).includes(active.textContent?.trim() ?? '')
      );
    },
    [scope, ['English', '中文', 'EN', '中']] as const,
  );
}

for (const width of [1440, 375] as const) {
  for (const [from, to] of [
    ['zh-CN', 'en-US'],
    ['en-US', 'zh-CN'],
  ] as const) {
    test.describe(`${width}px: ${from} -> ${to}`, () => {
      test.use({ viewport: { width, height: width === 375 ? 812 : 900 } });

      test('footer switch changes the page, keeps focus, and the choice survives reload and navigation', async ({
        page,
      }) => {
        await storeLocale(page, from);
        await page.goto('/');
        await expectLocale(page, from);

        const button = page
          .locator(SITE_FOOTER)
          .getByRole('button', { name: COPY[from].footerSwitch, exact: true });
        await button.click();
        await expectLocale(page, to);
        expect(await switchHasFocus(page, SITE_FOOTER)).toBe(true);

        await page.reload();
        await expectLocale(page, to);

        await page
          .locator(SITE_FOOTER)
          .getByRole('link', { name: COPY[to].series, exact: true })
          .click();
        await expect(page).toHaveURL(/\/series$/);
        await expectLocale(page, to);
      });

      test('header switch changes the page and keeps focus', async ({ page }) => {
        await storeLocale(page, from);
        await page.goto('/search');
        await expectLocale(page, from);

        if (width === 375) {
          await page
            .locator(SITE_HEADER)
            .getByRole('button', {
              name: from === 'zh-CN' ? '打开导航菜单' : 'Open navigation menu',
            })
            .click();
        }
        const button = page
          .locator(SITE_HEADER)
          .getByRole('button', { name: COPY[from].headerSwitch, exact: true })
          .filter({ visible: true });
        await button.click();
        await expectLocale(page, to);
        // On 375 the switch sits in the menu, which closes after the choice.
        if (width === 1440) expect(await switchHasFocus(page, SITE_HEADER)).toBe(true);
      });

      test('keyboard: Enter on the footer switch changes the page', async ({ page }) => {
        await storeLocale(page, from);
        await page.goto('/');
        await expectLocale(page, from);
        const button = page
          .locator(SITE_FOOTER)
          .getByRole('button', { name: COPY[from].footerSwitch, exact: true });
        await button.focus();
        await page.keyboard.press('Enter');
        await expectLocale(page, to);
        expect(await switchHasFocus(page, SITE_FOOTER)).toBe(true);
      });
    });
  }
}
