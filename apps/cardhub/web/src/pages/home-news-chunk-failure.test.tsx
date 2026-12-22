import { useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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
  let failRow: (error: Error) => void = () => undefined;
  const rowGate = new Promise<void>((_resolve, reject) => {
    failRow = reject;
  });
  // Nothing awaits a failed gate until the lazy import runs.
  rowGate.catch(() => undefined);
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
    failRow: (error: Error) => failRow(error),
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

// Makes the NewsRow chunk fail to load.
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

describe('home news row chunk failure (CH-214 §5-4)', () => {
  it('never shows the news block when the row chunk fails, and leaves the rest of the page alone', async () => {
    Object.assign(newsState, queryState({ items: [article(0)], nextCursor: null }));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const seen: boolean[] = [];
    const observer = new MutationObserver(() => {
      seen.push(document.getElementById('home-news-title') !== null);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    renderHome();
    await screen.findByRole('heading', { level: 1 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('heading', { name: '最新资讯' })).toBeNull();

    harness.failRow(new Error('Failed to fetch dynamically imported module'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    observer.disconnect();
    expect(seen).not.toContain(true);
    expect(screen.queryByRole('heading', { name: '最新资讯' })).toBeNull();
    expect(document.getElementById('home-news-title')).toBeNull();
    expect(screen.queryByText(/资讯标题/)).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    consoleError.mockRestore();
  });
});
