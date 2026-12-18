import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { t } from '@repo/shared';
import { rootStore } from '../stores/root-store';
import { NewsListPage } from './news-list';

if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = vi.fn();
if (!HTMLElement.prototype.hasPointerCapture) HTMLElement.prototype.hasPointerCapture = vi.fn();
if (!HTMLElement.prototype.releasePointerCapture) {
  HTMLElement.prototype.releasePointerCapture = vi.fn();
}
if (typeof ResizeObserver === 'undefined') {
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverMock);
}

const INJECTED = 'QA-INJECTED-news';

const list = {
  pages: [] as Array<{ items: Array<Record<string, unknown>>; nextCursor: string | null }>,
  isLoading: false,
  isError: false,
  isFetchNextPageError: false,
  isFetchingNextPage: false,
  hasNextPage: false,
  fetchNextPage: vi.fn(),
  refetch: vi.fn(),
};
const cats = {
  rows: [
    { slug: 'tour', name: '赛事', sortOrder: 0 },
    { slug: 'shop', name: '店铺', sortOrder: 1 },
  ],
  isPending: false,
  isError: false,
};
const listInputs: Array<Record<string, unknown>> = [];
const listEnabled: boolean[] = [];

vi.mock('../lib/trpc', () => ({
  clearActiveQueryClient: vi.fn(),
  trpc: {
    search: {
      global: {
        useQuery: () => ({ data: undefined, isFetching: false, isError: false, isSuccess: false }),
      },
    },
    news: {
      list: {
        useInfiniteQuery: (input: Record<string, unknown>, opts: { enabled?: boolean }) => {
          listInputs.push(input);
          listEnabled.push(opts.enabled !== false);
          const hasData = !list.isLoading && !(list.isError && list.pages.length === 0);
          return {
            data: hasData ? { pages: list.pages } : undefined,
            isLoading: list.isLoading,
            isPending: list.isLoading,
            isFetching: list.isLoading || list.isFetchingNextPage,
            isError: list.isError,
            error: list.isError
              ? { message: INJECTED, data: { code: 'INTERNAL_SERVER_ERROR' } }
              : null,
            isFetchNextPageError: list.isFetchNextPageError,
            isFetchingNextPage: list.isFetchingNextPage,
            hasNextPage: list.hasNextPage,
            errorUpdateCount: list.isError ? 1 : 0,
            dataUpdatedAt: hasData ? 1 : 0,
            fetchNextPage: list.fetchNextPage,
            refetch: list.refetch,
          };
        },
      },
      categories: {
        list: {
          useQuery: () => ({
            data: cats.isPending || cats.isError ? undefined : cats.rows,
            isPending: cats.isPending,
            isError: cats.isError,
            isSuccess: !cats.isPending && !cats.isError,
          }),
        },
      },
    },
  },
}));

function article(index: number, partial: Record<string, unknown> = {}) {
  return {
    id: '00000000-0000-4000-8000-00000000000' + index,
    slug: 'article-' + index,
    title: '文章' + index,
    summary: '摘要' + index,
    coverUrl: null,
    status: 'PUBLISHED',
    publishedAt: '2026-12-16T18:00:00.000Z',
    sourceUrl: null,
    createdAt: '2026-12-16T18:00:00.000Z',
    updatedAt: '2026-12-16T18:00:00.000Z',
    category: null,
    ...partial,
  };
}

function renderList(path = '/news') {
  const router = createMemoryRouter([{ path: '/news', element: <NewsListPage /> }], {
    initialEntries: [path],
  });
  return { router, ...render(<RouterProvider router={router} />) };
}

const params = (router: { state: { location: { search: string } } }) =>
  new URLSearchParams(router.state.location.search);

beforeEach(() => {
  rootStore.locale.setLocale('zh-CN');
  list.pages = [];
  list.isLoading = false;
  list.isError = false;
  list.isFetchNextPageError = false;
  list.isFetchingNextPage = false;
  list.hasNextPage = false;
  list.fetchNextPage = vi.fn();
  list.refetch = vi.fn();
  cats.isPending = false;
  cats.isError = false;
  listInputs.length = 0;
  listEnabled.length = 0;
});

describe('/news list (CH-214 §3)', () => {
  it('renders breadcrumbs, one h1, and rows with an h2 title, Shanghai date, and category', () => {
    list.pages = [
      {
        items: [
          article(1, {
            category: { slug: 'tour', name: '赛事' },
            coverUrl: 'https://img.example/c.png',
          }),
          article(2),
        ],
        nextCursor: null,
      },
    ];
    renderList();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: '资讯' })).toHaveAttribute(
      'tabindex',
      '-1',
    );
    const crumbs = screen.getByRole('navigation', { name: t('zh-CN', 'breadcrumb.aria') });
    expect(within(crumbs).getByRole('link', { name: '首页' })).toHaveAttribute('href', '/');
    expect(within(crumbs).getByText('资讯')).toHaveAttribute('aria-current', 'page');
    const rows = screen.getAllByRole('heading', { level: 2 });
    expect(rows.map((row) => row.textContent)).toEqual(['文章1', '文章2']);
    const first = rows[0]?.closest('a');
    expect(first).toHaveAttribute('href', '/news/article-1');
    expect(first).toHaveClass('scroll-mt-20', 'focus-visible:ring-2');
    if (!first) throw new Error('row link missing');
    expect(within(first).getByText('2026年12月17日').tagName).toBe('TIME');
    expect(within(first).getByText('赛事')).toBeInTheDocument();
    expect(first.querySelector('img')).toHaveAttribute('alt', '');
    const second = rows[1]?.closest('a');
    expect(second?.querySelector('img')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('共 2 篇');
    expect(listInputs.at(-1)).toEqual({ limit: 20 });
  });

  it('picks a category with replace, keeps it in the URL, and clears it on All', async () => {
    const user = userEvent.setup();
    list.pages = [{ items: [article(1)], nextCursor: null }];
    const { router } = renderList();
    const trigger = screen.getByRole('combobox', { name: '栏目' });
    expect(trigger).toHaveAttribute('id', 'news-category');
    expect(trigger).toHaveClass('scroll-mt-20');
    expect(trigger).toHaveTextContent('全部栏目');
    await user.click(trigger);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['全部栏目', '赛事', '店铺']);
    await user.click(screen.getByRole('option', { name: '店铺' }));
    expect(params(router).get('category')).toBe('shop');
    expect(router.state.historyAction).toBe('REPLACE');
    expect(listInputs.at(-1)).toMatchObject({ categorySlug: 'shop' });

    await user.click(screen.getByRole('combobox', { name: '栏目' }));
    await user.click(await screen.findByRole('option', { name: '全部栏目' }));
    expect(params(router).has('category')).toBe(false);
    expect(listInputs.at(-1)).not.toHaveProperty('categorySlug');
  });

  it('restores a known category from the URL and drops an unknown one with replace', () => {
    list.pages = [{ items: [article(1)], nextCursor: null }];
    const { unmount } = renderList('/news?category=tour');
    expect(screen.getByRole('combobox', { name: '栏目' })).toHaveTextContent('赛事');
    expect(listInputs.at(-1)).toMatchObject({ categorySlug: 'tour' });
    unmount();

    const { router } = renderList('/news?category=nope');
    expect(params(router).has('category')).toBe(false);
    expect(router.state.historyAction).toBe('REPLACE');
    expect(listInputs.at(-1)).not.toHaveProperty('categorySlug');
  });

  it('waits for categories, then disables the filter and sends the raw slug when they fail', () => {
    cats.isPending = true;
    const { unmount } = renderList('/news?category=tour');
    expect(listEnabled.at(-1)).toBe(false);
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    unmount();

    cats.isPending = false;
    cats.isError = true;
    list.pages = [{ items: [article(1)], nextCursor: null }];
    renderList('/news?category=tour');
    expect(screen.getByRole('combobox', { name: '栏目' })).toBeDisabled();
    expect(listInputs.at(-1)).toMatchObject({ categorySlug: 'tour' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a 4-row skeleton while loading', () => {
    list.isLoading = true;
    renderList();
    const busy = document.querySelector('ul[aria-busy="true"]');
    expect(busy?.children).toHaveLength(4);
    expect(busy?.firstElementChild).toHaveClass(
      'h-24',
      'animate-pulse',
      'motion-reduce:animate-none',
    );
  });

  it('shows fixed error copy without server text and retries', async () => {
    const user = userEvent.setup();
    list.isError = true;
    renderList();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('资讯加载失败');
    expect(document.body.textContent).not.toContain(INJECTED);
    await user.click(within(alert).getByRole('button', { name: '重试' }));
    expect(list.refetch).toHaveBeenCalled();
  });

  it('shows the empty box, and the category empty box with a way back to all', async () => {
    const user = userEvent.setup();
    list.pages = [{ items: [], nextCursor: null }];
    const { unmount } = renderList();
    expect(screen.getByText('还没有文章')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('共 0 篇');
    unmount();

    const { router } = renderList('/news?category=tour');
    expect(screen.getByText('这个栏目还没有文章')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '查看全部栏目' }));
    expect(params(router).has('category')).toBe(false);
  });

  it('loads more without moving focus, uses aria-busy instead of disabled, and alerts on failure', async () => {
    const user = userEvent.setup();
    list.pages = [{ items: [article(1)], nextCursor: 'c1' }];
    list.hasNextPage = true;
    const { unmount } = renderList();
    const more = screen.getByRole('button', { name: '加载更多' });
    await user.click(more);
    expect(list.fetchNextPage).toHaveBeenCalledTimes(1);
    expect(more).toHaveFocus();
    unmount();

    list.isFetchingNextPage = true;
    renderList();
    const busy = screen.getByRole('button', { name: '加载中…' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).not.toBeDisabled();
    await user.click(busy);
    expect(list.fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it('announces the new total after a page is added, and alerts when a page fails', () => {
    list.pages = [{ items: [article(1)], nextCursor: 'c1' }];
    list.hasNextPage = true;
    const { router } = renderList();
    expect(screen.getByRole('status')).toHaveTextContent('共 1 篇');
    list.pages = [
      { items: [article(1)], nextCursor: 'c1' },
      { items: [article(2)], nextCursor: 'c2' },
    ];
    list.isError = true;
    list.isFetchNextPageError = true;
    act(() => {
      void router.navigate('/news', { replace: true });
    });
    expect(screen.getByRole('status')).toHaveTextContent('共 2 篇');
    expect(screen.getByRole('alert')).toHaveTextContent('资讯加载失败');
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(2);
    expect(screen.getByRole('button', { name: '加载更多' })).not.toHaveAttribute('aria-disabled');
  });

  it('uses English copy and dates', () => {
    rootStore.locale.setLocale('en-US');
    list.pages = [{ items: [article(1)], nextCursor: null }];
    renderList();
    expect(screen.getByRole('heading', { level: 1, name: 'News' })).toBeInTheDocument();
    expect(screen.getByText('Dec 17, 2026')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('1 article');
    expect(screen.getByRole('combobox', { name: 'Category' })).toHaveTextContent('All categories');
  });
});
