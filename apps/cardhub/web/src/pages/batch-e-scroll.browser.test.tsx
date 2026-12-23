import '../styles/globals.css';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { commands, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { t } from '@repo/shared';
import { rootStore } from '../stores/root-store';

const seriesRow = (i: number) => ({
  slug: 'set-' + String(i),
  title: 'Set ' + String(i),
  description: 'desc',
  coverUrl: null,
  cardCount: 3,
  releaseDate: '2024-03-15',
});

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
      list: {
        useQuery: () => ({
          data: { items: Array.from({ length: 9 }, (_, i) => seriesRow(i)) },
          isLoading: false,
          isFetching: false,
          isError: false,
        }),
      },
    },
    categories: {
      list: {
        useQuery: () => ({
          data: {
            items: [1, 2, 3].map((i) => ({
              slug: 'cat-' + String(i),
              name: 'Category ' + String(i),
              description: null,
              seriesCount: 2,
            })),
          },
          isLoading: false,
          isError: false,
        }),
      },
    },
    news: {
      list: {
        useQuery: () => ({
          data: { items: [], nextCursor: null },
          isLoading: false,
          isError: false,
        }),
      },
    },
    notifications: {
      unreadCount: { useQuery: () => ({ data: undefined, isError: false, isLoading: false }) },
    },
  },
}));

vi.mock('../lib/releases-list', () => ({
  useReleasesList: () => ({
    data: { absent: true, items: [] },
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

import { HomePage } from './home';
import { SearchPage } from './search';

declare module 'vitest/browser' {
  interface BrowserCommands {
    setViewport: (width: number, height: number) => Promise<void>;
  }
}

const locales = ['zh-CN', 'en-US'] as const;
let router: ReturnType<typeof createMemoryRouter> | null = null;

function renderApp(path = '/') {
  router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <>
            <main id="main" tabIndex={-1}>
              <HomePage />
            </main>
            <div aria-hidden style={{ height: '200vh' }} />
          </>
        ),
      },
      {
        path: '/search',
        element: (
          <>
            <main id="main" tabIndex={-1}>
              <SearchPage />
            </main>
          </>
        ),
      },
      { path: '/series/:slug', element: <p>series</p> },
      { path: '/series', element: <p>series list</p> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 150));

afterEach(() => {
  cleanup();
  router = null;
  window.scrollTo(0, 0);
});

describe.each(locales)(
  'CH-262 §11 "All series" link is not hidden by the sticky header (%s)',
  (locale) => {
    beforeEach(() => rootStore.locale.setLocale(locale));

    for (const width of [375, 1440]) {
      it(
        String(width) + ': focus() on a partly covered link scrolls it fully below the header',
        async () => {
          await commands.setViewport(width, 900);
          renderApp('/');
          const link = await screen.findByRole('link', {
            name: t(locale, 'home.latest.all') + ' →',
          });
          const header = document.querySelector('header');
          if (!header) throw new Error('header missing');
          // Put the link partly under the header: its top sits 12px above the header bottom.
          const headerBottom = header.getBoundingClientRect().bottom;
          const top = link.getBoundingClientRect().top + window.scrollY;
          window.scrollTo(0, top - headerBottom + 12);
          await tick();
          expect(link.getBoundingClientRect().top).toBeLessThan(
            header.getBoundingClientRect().bottom,
          );
          link.focus();
          await tick();
          expect(link).toHaveFocus();
          expect(link.getBoundingClientRect().top).toBeGreaterThanOrEqual(
            header.getBoundingClientRect().bottom - 0.5,
          );
        },
      );
    }
  },
);

describe.each(locales)('CH-264 §4-6 inline search keeps the scroll position (%s)', (locale) => {
  beforeEach(() => rootStore.locale.setLocale(locale));

  const inline = () =>
    [...document.querySelectorAll<HTMLInputElement>('[data-header-search-inline] input')].find(
      (el) => el.getClientRects().length > 0,
    ) ?? null;

  it('1100: focusing, searching and going back keep scrollY 300', async () => {
    await commands.setViewport(1100, 700);
    renderApp('/');
    await waitFor(() => expect(inline()).not.toBeNull());
    await tick();
    window.scrollTo(0, 300);
    await tick();
    expect(Math.abs(window.scrollY - 300)).toBeLessThanOrEqual(2);

    await userEvent.keyboard('/');
    await waitFor(() => expect(inline()).toHaveFocus());
    await tick();
    expect(Math.abs(window.scrollY - 300)).toBeLessThanOrEqual(2);

    await userEvent.keyboard('ex{Enter}');
    await waitFor(() => expect(router?.state.location.pathname).toBe('/search'));
    await tick();
    await router?.navigate(-1);
    await waitFor(() => expect(router?.state.location.pathname).toBe('/'));
    await waitFor(() => expect(inline()).toHaveFocus());
    await tick();
    expect(Math.abs(window.scrollY - 300)).toBeLessThanOrEqual(2);
    const box = inline()?.getBoundingClientRect();
    const header = document.querySelector('header')?.getBoundingClientRect();
    expect(box && header && box.top >= header.top - 0.5 && box.bottom <= window.innerHeight).toBe(
      true,
    );

    await router?.navigate(1);
    await waitFor(() => expect(router?.state.location.pathname).toBe('/search'));
    await tick();
    await router?.navigate(-1);
    await waitFor(() => expect(router?.state.location.pathname).toBe('/'));
    await tick();
    expect(Math.abs(window.scrollY - 300)).toBeLessThanOrEqual(2);
  });

  it('1100: clicking the inline box keeps scrollY 300', async () => {
    await commands.setViewport(1100, 700);
    renderApp('/');
    await waitFor(() => expect(inline()).not.toBeNull());
    await tick();
    window.scrollTo(0, 300);
    await tick();
    const box = inline();
    if (!box) throw new Error('inline missing');
    await userEvent.click(box);
    await tick();
    expect(Math.abs(window.scrollY - 300)).toBeLessThanOrEqual(2);
  });
});
