import '../styles/globals.css';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { commands, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from 'react-router';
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
import { SearchPage } from '../pages/search';

declare module 'vitest/browser' {
  interface BrowserCommands {
    setViewport: (width: number, height: number) => Promise<void>;
  }
}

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
                <button type="button">home action</button>
                <input aria-label="note" />
              </>
            ),
          },
          { path: '/series', element: <button type="button">series action</button> },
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
const inlineInput = () => document.querySelector<HTMLElement>('[data-header-search-inline] input');

const locales = ['zh-CN', 'en-US'] as const;

afterEach(() => {
  cleanup();
  router = null;
});

beforeEach(() => {
  rootStore.session.signOut();
  rootStore.session.markSessionRefreshed();
});

describe.each(locales)('CH-264 "/" with the icon entry (%s)', (locale) => {
  beforeEach(() => rootStore.locale.setLocale(locale));

  for (const width of [1440, 375]) {
    for (const start of ['/', '/series']) {
      it(`${width} from ${start}: jumps to /search and focuses its search box`, async () => {
        await commands.setViewport(width, 800);
        renderApp(start);
        await userEvent.keyboard('/');
        await waitFor(() => expect(path()).toBe('/search'));
        const input = await screen.findByRole('searchbox');
        await waitFor(() => expect(input).toHaveFocus());
        expect(input).toHaveAttribute('aria-keyshortcuts', '/');
        expect(icon()).toHaveAttribute('aria-keyshortcuts', '/');
        await userEvent.keyboard('ex{Enter}');
        await waitFor(() => expect(path()).toBe('/search?q=ex'));
      });
    }

    it(`${width}: on /search only moves focus and leaves the URL alone`, async () => {
      await commands.setViewport(width, 800);
      renderApp('/search');
      const input = await screen.findByRole('searchbox');
      (document.activeElement as HTMLElement | null)?.blur();
      await userEvent.keyboard('/');
      await waitFor(() => expect(input).toHaveFocus());
      expect(path()).toBe('/search');
    });

    it(`${width}: back after "/" returns focus to the search icon (§4-4)`, async () => {
      await commands.setViewport(width, 800);
      renderApp('/');
      await userEvent.keyboard('/');
      const input = await screen.findByRole('searchbox');
      await waitFor(() => expect(input).toHaveFocus());
      await router?.navigate(-1);
      await waitFor(() => expect(path()).toBe('/'));
      await waitFor(() => expect(icon()).toHaveFocus());
    });
  }

  it('does not intercept "/" typed in an input, with Ctrl, or while a modal dialog is open', async () => {
    await commands.setViewport(1440, 800);
    renderApp('/');
    const note = screen.getByRole('textbox', { name: 'note' });
    await userEvent.click(note);
    await userEvent.keyboard('/');
    expect(note).toHaveValue('/');
    expect(path()).toBe('/');
    note.blur();
    await userEvent.keyboard('{Control>}/{/Control}');
    expect(path()).toBe('/');
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    await userEvent.keyboard('/');
    expect(path()).toBe('/');
    dialog.remove();
  });
});

describe.each(locales)('CH-264 "/" with the inline entry at 1100 (%s)', (locale) => {
  beforeEach(() => rootStore.locale.setLocale(locale));

  it('still focuses the inline box and stays on the page', async () => {
    await commands.setViewport(1100, 800);
    renderApp('/');
    await userEvent.keyboard('/');
    await waitFor(() => expect(inlineInput()).toHaveFocus());
    expect(path()).toBe('/');
  });
});
