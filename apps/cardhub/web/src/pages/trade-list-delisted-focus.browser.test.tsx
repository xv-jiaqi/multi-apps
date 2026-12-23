import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { commands, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type * as TrpcModule from '../lib/trpc';
import { rootStore } from '../stores/root-store';
import '../styles/globals.css';

declare module 'vitest/browser' {
  interface BrowserCommands {
    setViewport: (width: number, height: number) => Promise<void>;
  }
}

const items = vi.hoisted(() => [
  {
    id: 'l3',
    cardSlug: 'removed-card',
    card: null,
    kind: 'SELL',
    price: '200.00',
    currency: 'USD',
    imageUrls: [],
    contact: 'qa',
    note: null,
    condition: null,
    language: null,
    variantNote: null,
    status: 'OPEN',
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    seller: { id: 'seller', username: 'qa' },
  },
]);

vi.mock('../lib/trpc', async (importOriginal) => {
  const actual = await importOriginal<typeof TrpcModule>();
  return {
    clearActiveQueryClient: vi.fn(),
    shouldRetryQuery: actual.shouldRetryQuery,
    trpc: {
      useUtils: () => ({
        listings: {
          list: { invalidate: vi.fn() },
          byCard: { invalidate: vi.fn() },
          mine: { invalidate: vi.fn() },
        },
      }),
      search: {
        global: {
          useQuery: () => ({
            data: undefined,
            isFetching: false,
            isError: false,
            isSuccess: false,
            refetch: vi.fn(),
          }),
        },
      },
      cards: {
        bySlug: { useQuery: () => ({ data: undefined, isLoading: false, isError: false }) },
        search: {
          useQuery: () => ({
            data: undefined,
            isLoading: false,
            isFetching: false,
            isError: false,
            refetch: vi.fn(),
          }),
        },
      },
      listings: {
        list: {
          useInfiniteQuery: () => ({
            data: { pages: [{ items, nextCursor: null }] },
            isLoading: false,
            isPending: false,
            isError: false,
            isFetching: false,
            isFetchingNextPage: false,
            hasNextPage: false,
            error: null,
            errorUpdateCount: 0,
            dataUpdatedAt: 1,
            refetch: vi.fn(),
            fetchNextPage: vi.fn(),
          }),
        },
        close: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      },
      reports: { create: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) } },
    },
  };
});

import { TradeListPage } from './trade-list';

beforeEach(async () => {
  await commands.setViewport(1440, 900);
  rootStore.session.signIn('tok', { id: 'adm', username: 'adm', role: 'admin', bannedAt: null });
  rootStore.session.markSessionRefreshed();
});
afterEach(() => {
  cleanup();
  rootStore.session.signOut();
  rootStore.locale.setLocale('zh-CN');
});

describe.each([
  { locale: 'zh-CN', close: '关闭这条意向' },
  { locale: 'en-US', close: 'Close this listing' },
] as const)('delisted listing card focus fallback (CH-261 §7-3, $locale)', ({ locale, close }) => {
  it('moves focus to the listing card, not body, when the close button disappears', async () => {
    rootStore.locale.setLocale(locale);
    render(
      <MemoryRouter initialEntries={['/trade']}>
        <Routes>
          <Route path="/trade" element={<TradeListPage />} />
        </Routes>
      </MemoryRouter>,
    );
    const button = await screen.findByRole('button', { name: close });
    button.focus();
    expect(document.activeElement).toBe(button);

    act(() => {
      rootStore.session.signIn('tok', {
        id: 'adm',
        username: 'adm',
        role: 'admin',
        bannedAt: '2026-12-01T00:00:00.000Z',
      });
    });

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: close })).not.toBeInTheDocument(),
    );
    const card = document.getElementById('listing-l3-card');
    expect(card).not.toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(card);
  });

  it('shows a focus ring on the listing card when keyboard focus moves to it', async () => {
    rootStore.locale.setLocale(locale);
    render(
      <MemoryRouter initialEntries={['/trade']}>
        <Routes>
          <Route path="/trade" element={<TradeListPage />} />
        </Routes>
      </MemoryRouter>,
    );
    const button = await screen.findByRole('button', { name: close });
    for (let i = 0; i < 60 && document.activeElement !== button; i += 1) {
      await userEvent.keyboard('{Tab}');
    }
    expect(document.activeElement).toBe(button);

    act(() => {
      rootStore.session.signIn('tok', {
        id: 'adm',
        username: 'adm',
        role: 'admin',
        bannedAt: '2026-12-01T00:00:00.000Z',
      });
    });

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: close })).not.toBeInTheDocument(),
    );
    const card = document.getElementById('listing-l3-card');
    if (!card) throw new Error('listing card is missing');
    expect(document.activeElement).toBe(card);
    expect(card.matches(':focus-visible')).toBe(true);
    const shadow = getComputedStyle(card).boxShadow;
    expect(shadow).not.toBe('none');
    // The ring is a 2px spread layer; the card's own shadow-sm has no spread.
    const ring = shadow
      .split(/,(?![^(]*\))/)
      .map((layer) => layer.trim())
      .find((layer) => / 0px 0px 0px 2px$/.test(layer));
    expect(ring).toBeDefined();
    expect(ring).not.toMatch(/^rgba\(0, 0, 0, 0\)/);
  });
});
