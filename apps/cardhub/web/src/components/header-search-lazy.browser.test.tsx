import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from 'vitest/browser';
import { commands } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { rootStore } from '../stores/root-store';
import { HeaderSearchLazy } from './header-search-lazy';

vi.mock('../lib/trpc', () => ({
  trpc: {
    search: {
      global: {
        useQuery: () => ({
          data: { cards: [], series: [] },
          isFetching: false,
          isError: false,
          isSuccess: true,
          refetch: vi.fn(),
        }),
      },
    },
  },
}));

declare module 'vitest/browser' {
  interface BrowserCommands {
    setViewport: (width: number, height: number) => Promise<void>;
  }
}

function Location() {
  const location = useLocation();
  return <output aria-label="location">{location.pathname + location.search}</output>;
}

type Loader = NonNullable<Parameters<typeof HeaderSearchLazy>[0]['load']>;

const locales = [
  { locale: 'zh-CN', label: '全站搜索' },
  { locale: 'en-US', label: 'Search Cardhub' },
] as const;

function renderLazy(load?: Loader) {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <button type="button">before</button>
      <div className="w-56">
        <HeaderSearchLazy placement="inline" load={load} />
      </div>
      <Routes>
        <Route path="*" element={<Location />} />
      </Routes>
    </MemoryRouter>,
  );
}

function delayedLoad(ms: number): Loader {
  return () =>
    new Promise((resolve) => {
      setTimeout(() => resolve(import('./header-search')), ms);
    });
}

const field = (label: string) => screen.getByLabelText(label);
// The stand-in input sits in a <form role="search">; the loaded Combobox input does not.
const loaded = (label: string) => field(label).closest('form') === null;
const locationText = () => decodeURIComponent(screen.getByLabelText('location').textContent ?? '');

beforeEach(async () => {
  await commands.setViewport(1100, 800);
});
afterEach(() => cleanup());

describe.each(locales)(
  'HeaderSearchLazy focus in a real browser ($locale)',
  ({ locale, label }) => {
    beforeEach(() => {
      rootStore.locale.setLocale(locale);
    });

    it('keeps every character typed right after a mouse click, while the chunk is still loading', async () => {
      renderLazy(delayedLoad(1500));
      await userEvent.click(field(label));
      await userEvent.keyboard('pikachu');
      expect(field(label)).toHaveValue('pikachu');
      await waitFor(() => expect(loaded(label)).toBe(true), { timeout: 5000 });
      expect(field(label)).toHaveValue('pikachu');
      expect(field(label)).toHaveFocus();
    });

    it('keeps every character typed right after a mouse click, when the chunk is already cached', async () => {
      renderLazy(() => import('./header-search'));
      await userEvent.click(field(label));
      await userEvent.keyboard('pikachu');
      expect(field(label)).toHaveValue('pikachu');
      await waitFor(() => expect(loaded(label)).toBe(true));
      expect(field(label)).toHaveValue('pikachu');
      expect(field(label)).toHaveFocus();
    });

    it('accepts typing and Enter after the chunk fails to load, without clicking again', async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      renderLazy(() => Promise.reject(new Error('chunk load failed')));
      await userEvent.click(field(label));
      await waitFor(() => expect(field(label)).toHaveFocus());
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(field(label)).toHaveFocus();
      await userEvent.keyboard('abc');
      expect(field(label)).toHaveValue('abc');
      await userEvent.keyboard('{Enter}');
      await waitFor(() => expect(locationText()).toBe('/search?q=abc'));
      errors.mockRestore();
    });

    it('accepts typing and Enter after the chunk fails to load, when reached with Tab', async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      renderLazy(() => Promise.reject(new Error('chunk load failed')));
      screen.getByRole('button', { name: 'before' }).focus();
      await userEvent.keyboard('{Tab}');
      expect(field(label)).toHaveFocus();
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(field(label)).toHaveFocus();
      await userEvent.keyboard('abc{Enter}');
      await waitFor(() => expect(locationText()).toBe('/search?q=abc'));
      errors.mockRestore();
    });

    it('keeps focus and typing when reached with Tab', async () => {
      renderLazy(delayedLoad(800));
      screen.getByRole('button', { name: 'before' }).focus();
      await userEvent.keyboard('{Tab}pika');
      expect(field(label)).toHaveFocus();
      expect(field(label)).toHaveValue('pika');
      await waitFor(() => expect(loaded(label)).toBe(true), { timeout: 5000 });
      expect(field(label)).toHaveValue('pika');
      expect(field(label)).toHaveFocus();
    });

    it('keeps focus and typing when reached with /', async () => {
      renderLazy(delayedLoad(800));
      await userEvent.keyboard('/pika');
      expect(field(label)).toHaveFocus();
      expect(field(label)).toHaveValue('pika');
      await waitFor(() => expect(loaded(label)).toBe(true), { timeout: 5000 });
      expect(field(label)).toHaveValue('pika');
      expect(field(label)).toHaveFocus();
    });
  },
);
