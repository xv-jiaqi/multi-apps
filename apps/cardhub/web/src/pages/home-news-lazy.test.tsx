import { useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { rootStore } from '../stores/root-store';

type QueryState = {
  data: unknown;
  isLoading: boolean;
  isPending: boolean;
  isFetching: boolean;
  isError: boolean;
  error: { message: string } | null;
  errorUpdateCount: number;
  dataUpdatedAt: number;
  refetch: () => void;
};

const harness = vi.hoisted(() => {
  let version = 0;
  const listeners = new Set<() => void>();
  let releaseRow: () => void = () => undefined;
  const rowGate = new Promise<void>((resolve) => {
    releaseRow = resolve;
  });
  return {
    version: () => version,
    emit() {
      version += 1;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    rowGate,
    releaseRow: () => releaseRow(),
  };
});

function useBus() {
  useSyncExternalStore(harness.subscribe, harness.version, harness.version);
}

function queryState(data: unknown): QueryState {
  return {
    data,
    isLoading: false,
    isPending: false,
    isFetching: false,
    isError: false,
    error: null,
    errorUpdateCount: 0,
    dataUpdatedAt: 1,
    refetch: vi.fn(),
  };
}

const emptyList = queryState({ items: [] });
const newsState = queryState({ items: [], nextCursor: null });

vi.mock('../lib/trpc', () => ({
  clearActiveQueryClient: vi.fn(),
  trpc: {
    search: {
      global: {
        useQuery: () => ({
          data: undefined,
          isLoading: false,
          isFetching: false,
          isPending: false,
          isError: false,
          errorUpdateCount: 0,
          dataUpdatedAt: 0,
        }),
      },
    },
    series: {
      list: {
        useQuery: () => {
          useBus();
          return emptyList;
        },
      },
    },
    categories: {
      list: {
        useQuery: () => {
          useBus();
          return emptyList;
        },
      },
    },
    news: {
      list: {
        useQuery: () => {
          useBus();
          return newsState;
        },
      },
    },
  },
}));

vi.mock('../lib/releases-list', () => ({
  useReleasesList: () => {
    useBus();
    return queryState({ absent: true, items: [] });
  },
}));

// Holds the NewsRow chunk back until the test releases it.
vi.mock('../components/news-row', async () => {
  await harness.rowGate;
  return await vi.importActual('../components/news-row');
});

import { HomePage } from './home';

function article(index: number, coverUrl: string | null = null) {
  return {
    id: '00000000-0000-4000-8000-00000000000' + index,
    slug: 'news-' + index,
    title: '资讯标题' + index,
    summary: '摘要' + index,
    coverUrl,
    status: 'PUBLISHED',
    publishedAt: '2026-12-16T18:00:00.000Z',
    sourceUrl: null,
    createdAt: '2026-12-16T18:00:00.000Z',
    updatedAt: '2026-12-16T18:00:00.000Z',
    category: null,
  };
}

function renderHome() {
  render(
    <MemoryRouter>
      <HomePage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  rootStore.locale.setLocale('zh-CN');
  rootStore.session.signOut();
});

describe('home news rows load as their own chunk (CH-214 §5)', () => {
  it('shows the block title and size-holding placeholders while the rows load, then the rows', async () => {
    Object.assign(
      newsState,
      queryState({
        items: [article(0, 'https://example.com/a.png'), article(1)],
        nextCursor: null,
      }),
    );
    renderHome();

    const heading = await screen.findByRole('heading', { level: 2, name: '最新资讯' });
    const section = heading.closest('section');
    if (!section) throw new Error('section missing');
    expect(within(section).queryByRole('heading', { level: 3 })).toBeNull();
    expect(within(section).queryByRole('link', { name: /资讯标题/ })).toBeNull();
    const placeholders = section.querySelectorAll('li > [aria-hidden="true"]');
    expect(placeholders).toHaveLength(2);
    // Same text and layout classes as the real row, so the height matches.
    expect(placeholders[0]?.textContent).toContain('资讯标题0');
    expect(placeholders[0]?.querySelector('.aspect-\\[2\\/1\\]')).not.toBeNull();
    expect(placeholders[1]?.querySelector('.aspect-\\[2\\/1\\]')).toBeNull();

    harness.releaseRow();
    expect(await screen.findByRole('heading', { level: 3, name: '资讯标题0' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: '资讯标题1' })).toBeInTheDocument();
    expect(section.querySelector('li > [aria-hidden="true"]')).toBeNull();
    expect(within(section).getByRole('link', { name: /资讯标题0/ })).toHaveAttribute(
      'href',
      '/news/news-0',
    );
  });
});
