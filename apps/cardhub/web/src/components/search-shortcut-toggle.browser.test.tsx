import '../styles/globals.css';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { commands, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from 'react-router';
import { t } from '@repo/shared';
import { rootStore } from '../stores/root-store';

vi.mock('../lib/trpc', () => ({
  clearActiveQueryClient: vi.fn(),
  trpc: {
    search: {
      global: {
        useQuery: () => ({
          data: { query: '', cards: [], series: [], total: 0 },
          isLoading: false,
          isFetching: false,
          isError: false,
          isSuccess: true,
          isPlaceholderData: false,
          error: null,
          refetch: vi.fn(),
        }),
      },
    },
    series: {
      list: { useQuery: () => ({ data: { items: [] }, isLoading: false, isError: false }) },
    },
    notifications: {
      unreadCount: { useQuery: () => ({ data: undefined, isError: false, isLoading: false }) },
    },
  },
}));

import { SiteHeader } from './site-header';
import { SiteFooter } from './site-footer';
import { SearchPage } from '../pages/search';

declare module 'vitest/browser' {
  interface BrowserCommands {
    setViewport: (width: number, height: number) => Promise<void>;
  }
}

const KEY = 'cardhub:search-shortcut';

function Location() {
  const location = useLocation();
  return <output aria-label="location">{location.pathname + location.search}</output>;
}

let router: ReturnType<typeof createMemoryRouter> | null = null;

function renderApp(path = '/') {
  router = createMemoryRouter(
    [
      {
        element: (
          <>
            <SiteHeader />
            <main id="main" tabIndex={-1}>
              <Outlet />
            </main>
            <Location />
          </>
        ),
        children: [
          {
            path: '/',
            element: (
              <>
                <SiteFooter />
                <button type="button">home action</button>
                <input aria-label="note" />
              </>
            ),
          },
          {
            path: '/series',
            element: (
              <>
                <SiteFooter />
                <button type="button">series action</button>
              </>
            ),
          },
          { path: '/search', element: <SearchPage /> },
        ],
      },
    ],
    { initialEntries: path === '/' ? ['/'] : ['/', path], initialIndex: path === '/' ? 0 : 1 },
  );
  render(<RouterProvider router={router} />);
}

const path = () => decodeURIComponent(screen.getByLabelText('location').textContent ?? '');
const icon = () => document.querySelector<HTMLElement>('[data-header-search-icon]');
const inlineInput = () =>
  document.querySelector<HTMLInputElement>('[data-header-search-inline] input');
const locales = ['zh-CN', 'en-US'] as const;
const toggle = (locale: (typeof locales)[number]) =>
  screen.getByRole('checkbox', { name: t(locale, 'footer.searchShortcut') });

async function pressSlash() {
  let prevented: boolean | null = null;
  const record = (event: KeyboardEvent) => {
    if (event.key === '/') prevented = event.defaultPrevented;
  };
  window.addEventListener('keydown', record);
  await userEvent.keyboard('/');
  window.removeEventListener('keydown', record);
  return prevented;
}

afterEach(() => {
  cleanup();
  router = null;
  window.localStorage.removeItem(KEY);
});

beforeEach(() => {
  window.localStorage.removeItem(KEY);
  rootStore.session.signOut();
  rootStore.session.markSessionRefreshed();
});

describe.each(locales)('CH-265 search shortcut toggle (%s)', (locale) => {
  beforeEach(() => rootStore.locale.setLocale(locale));

  for (const width of [1440, 1100, 375]) {
    it(
      String(width) + ': the footer shows a checked toggle between theme and language',
      async () => {
        await commands.setViewport(width, 800);
        renderApp('/');
        const box = toggle(locale);
        expect(box).toBeChecked();
        const footer = box.closest('footer');
        expect(footer).not.toBeNull();
        const focusables = [
          ...(footer?.querySelectorAll<HTMLElement>('a, button, input, select') ?? []),
        ];
        const themeInputs = focusables.filter((el) => el.getAttribute('name') === 'theme');
        const lastTheme = themeInputs.at(-1);
        const language = footer?.querySelector('button[lang]');
        expect(lastTheme).toBeDefined();
        expect(language).toBeTruthy();
        if (lastTheme) {
          expect(
            lastTheme.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING,
          ).not.toBe(0);
        }
        if (language) {
          expect(box.compareDocumentPosition(language) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
            0,
          );
        }
        expect(box.closest('label')?.getBoundingClientRect().height ?? 0).toBeGreaterThanOrEqual(
          24,
        );
      },
    );

    it(
      String(width) + ': turning it off stops "/" and survives reload and navigation',
      async () => {
        await commands.setViewport(width, 800);
        renderApp('/');
        const box = toggle(locale);
        await userEvent.click(box);
        expect(box).not.toBeChecked();
        expect(window.localStorage.getItem(KEY)).toBe('off');
        await userEvent.keyboard(' ');
        expect(box).toHaveFocus();
        expect(box).toBeChecked();
        await userEvent.keyboard(' ');
        expect(box).toHaveFocus();
        expect(box).not.toBeChecked();

        const before = document.activeElement;
        expect(await pressSlash()).toBe(false);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(path()).toBe('/');
        expect(document.activeElement).toBe(before);
        if (width === 1100) expect(inlineInput()).not.toHaveAttribute('aria-keyshortcuts');
        else expect(icon()).not.toHaveAttribute('aria-keyshortcuts');

        cleanup();
        renderApp('/series');
        expect(toggle(locale)).not.toBeChecked();
        expect(await pressSlash()).toBe(false);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(path()).toBe('/series');

        await userEvent.click(toggle(locale));
        expect(window.localStorage.getItem(KEY)).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: 'series action' }));
        await userEvent.keyboard('/');
        if (width === 1100) await waitFor(() => expect(inlineInput()).toHaveFocus());
        else await waitFor(() => expect(path()).toBe('/search'));
      },
    );
  }

  it('other stored values and read errors count as on', async () => {
    await commands.setViewport(1440, 800);
    window.localStorage.setItem(KEY, 'nope');
    renderApp('/');
    expect(toggle(locale)).toBeChecked();
  });

  it('follows changes made in another tab', async () => {
    await commands.setViewport(1440, 800);
    renderApp('/');
    window.localStorage.setItem(KEY, 'off');
    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: 'off' }));
    await waitFor(() => expect(toggle(locale)).not.toBeChecked());
    expect(icon()).not.toHaveAttribute('aria-keyshortcuts');
    expect(await pressSlash()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(path()).toBe('/');
    window.localStorage.removeItem(KEY);
    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: null }));
    await waitFor(() => expect(toggle(locale)).toBeChecked());
    expect(icon()).toHaveAttribute('aria-keyshortcuts', '/');
  });

  it('on /search the hint line and aria-keyshortcuts follow the toggle', async () => {
    await commands.setViewport(375, 800);
    renderApp('/search');
    const hint = t(locale, 'search.shortcutHint');
    expect(await screen.findByText(hint)).toBeInTheDocument();
    const input = await screen.findByRole('searchbox');
    await waitFor(() => expect(input).toHaveAttribute('aria-keyshortcuts', '/'));
    await userEvent.click(toggle(locale));
    await waitFor(() => expect(screen.queryByText(hint)).toBeNull());
    expect(input).not.toHaveAttribute('aria-keyshortcuts');
    expect(toggle(locale)).toHaveFocus();
  });
});

// CH-265 §8-9 v1.1: with the toggle off, "/" is not prevented, focus and route stay,
// and the header search chunk is not requested. The chunk request is observed at the
// module layer: the lazy loader imports './header-search'.
const chunkLoads = vi.hoisted(() => ({ count: 0 }));
vi.mock('./header-search', async (importOriginal) => {
  chunkLoads.count += 1;
  return importOriginal();
});

const headerSearchRequested = () =>
  performance
    .getEntriesByType('resource')
    .some((entry) => /header-search(\.tsx|-[\w-]+\.js)/.test(entry.name));

describe.each(locales)('CH-265 §8-9 v1.1 "/" while the toggle is off (%s)', (locale) => {
  beforeEach(() => {
    rootStore.locale.setLocale(locale);
    window.localStorage.setItem(KEY, 'off');
  });

  for (const width of [1440, 1100, 375]) {
    it(
      String(width) + ': off keeps default, focus and route, and loads no header search chunk',
      async () => {
        await commands.setViewport(width, 800);
        renderApp('/');
        await new Promise((resolve) => setTimeout(resolve, 300));
        const loadsBefore = chunkLoads.count;
        performance.clearResourceTimings();
        const before = document.activeElement;
        expect(await pressSlash()).toBe(false);
        await new Promise((resolve) => setTimeout(resolve, 800));
        expect(path()).toBe('/');
        expect(document.activeElement).toBe(before);
        expect(chunkLoads.count).toBe(loadsBefore);
        expect(headerSearchRequested()).toBe(false);
        if (width === 1100) expect(inlineInput()).not.toHaveAttribute('aria-keyshortcuts');
        else expect(icon()).not.toHaveAttribute('aria-keyshortcuts');
      },
    );
  }

  it('1100: off does nothing after the inline chunk was loaded by a click', async () => {
    await commands.setViewport(1100, 800);
    renderApp('/');
    const box = inlineInput();
    if (!box) throw new Error('inline missing');
    await userEvent.click(box);
    await waitFor(() => expect(chunkLoads.count).toBeGreaterThan(0));
    (document.activeElement as HTMLElement | null)?.blur();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const before = document.activeElement;
    expect(await pressSlash()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(path()).toBe('/');
    expect(document.activeElement).toBe(before);
    expect(inlineInput()).not.toHaveAttribute('aria-keyshortcuts');
  });

  it('1440: on, "/" from the icon still goes to /search (control)', async () => {
    window.localStorage.removeItem(KEY);
    await commands.setViewport(1440, 800);
    renderApp('/');
    await userEvent.keyboard('/');
    await waitFor(() => expect(path()).toBe('/search'));
  });

  it('1100: on, "/" loads the header search chunk and focuses the inline box (control)', async () => {
    window.localStorage.removeItem(KEY);
    await commands.setViewport(1100, 800);
    renderApp('/');
    await userEvent.keyboard('/');
    await waitFor(() => expect(inlineInput()).toHaveFocus());
    expect(chunkLoads.count).toBeGreaterThan(0);
  });
});
