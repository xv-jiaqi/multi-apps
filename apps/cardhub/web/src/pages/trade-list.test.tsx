import { APP_ERROR_CODES } from '@repo/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useSearchParams } from 'react-router';
import type * as TrpcModule from '../lib/trpc';
import { rootStore } from '../stores/root-store';
import { CONTACT_SIGN_IN_LINK_CLASS } from '../components/contact-sign-in-link';
import { TradeListPage } from './trade-list';

if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = vi.fn();
}
if (!HTMLElement.prototype.hasPointerCapture) {
  HTMLElement.prototype.hasPointerCapture = vi.fn();
}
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

type ListInput = {
  sort?: string;
  currency?: string;
  cardSlug?: string;
  minPrice?: number;
  maxPrice?: number;
};

const listHarness = vi.hoisted(() => ({
  inputs: [] as ListInput[],
  options: [] as Array<{ retry?: (count: number, error: { data?: { code?: string } }) => boolean }>,
  items: [] as Array<Record<string, unknown>>,
  isError: false,
  isLoading: false,
  isFetching: false,
  errorMessage: 'network down',
  errorCode: null as string | null,
  refetch: vi.fn(),
}));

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
        bySlug: {
          useQuery: () => ({ data: undefined, isLoading: false, isError: false }),
        },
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
          useInfiniteQuery: (
            input: ListInput,
            options: { retry?: (count: number, error: { data?: { code?: string } }) => boolean },
          ) => {
            listHarness.inputs.push(input);
            listHarness.options.push(options);
            return {
              data: listHarness.isLoading
                ? undefined
                : { pages: [{ items: listHarness.items, nextCursor: null }] },
              isLoading: listHarness.isLoading,
              isPending: listHarness.isLoading,
              isError: listHarness.isError,
              isFetching: listHarness.isFetching,
              isFetchingNextPage: false,
              hasNextPage: false,
              error: listHarness.isError
                ? {
                    message: listHarness.errorMessage,
                    data: listHarness.errorCode ? { code: listHarness.errorCode } : undefined,
                  }
                : null,
              errorUpdateCount: listHarness.isError ? 1 : 0,
              dataUpdatedAt: listHarness.isError ? 0 : 1,
              refetch: listHarness.refetch,
              fetchNextPage: vi.fn(),
            };
          },
        },
        close: {
          useMutation: () => ({ mutate: vi.fn(), isPending: false }),
        },
      },
      reports: {
        create: {
          useMutation: () => ({ mutate: vi.fn(), isPending: false }),
        },
      },
    },
  };
});

function SearchProbe() {
  const [params] = useSearchParams();
  return <output aria-label="search">{params.toString()}</output>;
}

function renderTrade(search = '') {
  return render(
    <MemoryRouter initialEntries={[`/trade${search}`]}>
      <Routes>
        <Route
          path="/trade"
          element={
            <>
              <TradeListPage />
              <SearchProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

function latestInput() {
  const input = listHarness.inputs.at(-1);
  if (!input) throw new Error('listings.list was not called');
  return input;
}

function searchText() {
  return screen.getByLabelText('search').textContent ?? '';
}

async function openSort(user: ReturnType<typeof userEvent.setup>) {
  const sortLabel = screen.getByText('排序').closest('label');
  if (!sortLabel) throw new Error('sort filter is missing');
  await user.click(within(sortLabel).getByRole('combobox'));
}

function listingWithPhoto(imageUrls: string[]) {
  return {
    id: 'l1',
    cardSlug: 'aurora-knight',
    card: {
      slug: 'aurora-knight',
      name: '极光骑士',
      imageUrl: null,
      seriesSlug: 'starter',
      seriesTitle: '启程',
    },
    kind: 'SELL',
    price: '200.00',
    currency: 'USD',
    imageUrls,
    contact: 'qa',
    note: null,
    condition: null,
    language: null,
    variantNote: null,
    status: 'OPEN',
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    seller: { id: 'seller', username: 'qa' },
  };
}

describe('TradeListPage price filters', () => {
  beforeEach(() => {
    listHarness.inputs.length = 0;
    listHarness.options.length = 0;
    listHarness.items = [];
    listHarness.isError = false;
    listHarness.isLoading = false;
    listHarness.isFetching = false;
    listHarness.errorMessage = 'network down';
    listHarness.errorCode = null;
    listHarness.refetch.mockClear();
    rootStore.session.signOut();
    rootStore.locale.setLocale('zh-CN');
  });

  it('defaults a price sort with no currency to CNY', async () => {
    renderTrade('?sort=price_desc');

    await screen.findByText('没有符合条件的意向');
    expect(screen.queryByText('加载失败')).not.toBeInTheDocument();
    expect(searchText()).not.toContain('currency=');
    expect(latestInput()).toMatchObject({
      sort: 'price_desc',
      currency: 'CNY',
      minPrice: undefined,
      maxPrice: undefined,
    });
  });

  it('writes the default currency when a price range is committed without one in the URL', async () => {
    const user = userEvent.setup();
    renderTrade('?sort=price_asc');

    await user.type(screen.getByRole('textbox', { name: '最低价' }), '10');
    await user.type(screen.getByRole('textbox', { name: '最高价' }), '20');
    await user.tab();

    await waitFor(() => {
      const search = screen.getByLabelText('search').textContent ?? '';
      expect(search).toContain('sort=price_asc');
      expect(search).toContain('currency=CNY');
      expect(search).toContain('min=10');
      expect(search).toContain('max=20');
    });
    expect(latestInput()).toMatchObject({
      sort: 'price_asc',
      currency: 'CNY',
      minPrice: 10,
      maxPrice: 20,
    });
  });

  it('drops a price range when the URL has no currency', async () => {
    renderTrade('?min=10&max=30');

    await screen.findByText('暂无交易意向');
    await waitFor(() => {
      const search = searchText();
      expect(search).not.toContain('min=');
      expect(search).not.toContain('max=');
    });
    expect(screen.queryByText('加载失败')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '清除 价格区间' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /筛选与排序（/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '筛选与排序' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '最低价' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: '最高价' })).toHaveValue('');
    expect(latestInput()).toMatchObject({
      sort: 'newest',
      currency: undefined,
      minPrice: undefined,
      maxPrice: undefined,
    });
  });

  it('removes a shared price range without currency while keeping a price sort', async () => {
    renderTrade('?sort=price_asc&min=10&max=30');

    await waitFor(() => {
      const search = searchText();
      expect(search).toContain('sort=price_asc');
      expect(search).not.toContain('min=');
      expect(search).not.toContain('max=');
      expect(search).not.toContain('currency=');
    });
    expect(latestInput()).toMatchObject({
      sort: 'price_asc',
      currency: 'CNY',
      minPrice: undefined,
      maxPrice: undefined,
    });
  });

  it('resets a price sort when the currency chip is cleared', async () => {
    const user = userEvent.setup();
    renderTrade();

    await openSort(user);
    await user.keyboard('{ArrowDown}{Enter}');

    await waitFor(() => {
      expect(searchText()).toContain('sort=price_asc');
      expect(searchText()).not.toContain('currency=');
    });
    expect(latestInput()).toMatchObject({ sort: 'price_asc', currency: 'CNY' });

    await user.click(screen.getByRole('button', { name: '清除 货币' }));

    await waitFor(() => {
      const search = searchText();
      expect(search).not.toContain('sort=');
      expect(search).not.toContain('currency=');
      expect(search).not.toContain('min=');
      expect(search).not.toContain('max=');
    });
    expect(screen.queryByText('加载失败')).not.toBeInTheDocument();
    expect(latestInput()).toMatchObject({
      sort: 'newest',
      currency: undefined,
      minPrice: undefined,
      maxPrice: undefined,
    });
  });

  it('drops a price sort default currency when returning to newest', async () => {
    const user = userEvent.setup();
    renderTrade();

    await openSort(user);
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => {
      expect(searchText()).toContain('sort=price_asc');
      expect(searchText()).not.toContain('currency=');
    });
    expect(latestInput()).toMatchObject({ sort: 'price_asc', currency: 'CNY' });

    await openSort(user);
    await user.keyboard('{ArrowUp}{Enter}');

    await waitFor(() => {
      expect(searchText()).not.toContain('sort=');
      expect(searchText()).not.toContain('currency=');
    });
    expect(latestInput()).toMatchObject({
      sort: 'newest',
      currency: undefined,
      minPrice: undefined,
      maxPrice: undefined,
    });
  });

  it('keeps a currency the user picked when returning to newest', async () => {
    const user = userEvent.setup();
    renderTrade();

    await user.click(screen.getByRole('combobox', { name: '货币' }));
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(searchText()).toContain('currency=CNY'));

    await openSort(user);
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => {
      expect(searchText()).toContain('sort=price_asc');
      expect(searchText()).toContain('currency=CNY');
    });

    await openSort(user);
    await user.keyboard('{ArrowUp}{Enter}');

    await waitFor(() => {
      expect(searchText()).not.toContain('sort=');
      expect(searchText()).toContain('currency=CNY');
    });
    expect(latestInput()).toMatchObject({ sort: 'newest', currency: 'CNY' });
  });

  it('removes currency auto-attached by a price range when that range is cleared', async () => {
    const user = userEvent.setup();
    renderTrade();

    await openSort(user);
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(searchText()).toContain('sort=price_asc'));

    await user.type(screen.getByRole('textbox', { name: '最低价' }), '10');
    await user.tab();

    await waitFor(() => {
      expect(searchText()).toContain('currency=CNY');
      expect(searchText()).toContain('min=10');
    });
    expect(latestInput()).toMatchObject({ sort: 'price_asc', currency: 'CNY', minPrice: 10 });

    await user.click(screen.getByRole('button', { name: '清除 价格区间' }));

    await waitFor(() => {
      const search = searchText();
      expect(search).toContain('sort=price_asc');
      expect(search).not.toContain('currency=');
      expect(search).not.toContain('min=');
    });
    expect(latestInput()).toMatchObject({
      sort: 'price_asc',
      currency: 'CNY',
      minPrice: undefined,
      maxPrice: undefined,
    });
  });

  it('keeps a user-selected currency when the price range is cleared', async () => {
    const user = userEvent.setup();
    renderTrade();

    await user.click(screen.getByRole('combobox', { name: '货币' }));
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');
    await waitFor(() => expect(searchText()).toContain('currency=USD'));

    await user.type(screen.getByRole('textbox', { name: '最低价' }), '10');
    await user.tab();
    await waitFor(() => expect(searchText()).toContain('min=10'));

    await user.click(screen.getByRole('button', { name: '清除 价格区间' }));

    await waitFor(() => {
      const search = searchText();
      expect(search).toContain('currency=USD');
      expect(search).not.toContain('min=');
      expect(search).not.toContain('sort=');
    });
    expect(latestInput()).toMatchObject({ sort: 'newest', currency: 'USD', minPrice: undefined });
  });

  it('removes a range-attached currency when price sort returns to newest', async () => {
    const user = userEvent.setup();
    renderTrade();

    await openSort(user);
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(searchText()).toContain('sort=price_asc'));

    await user.type(screen.getByRole('textbox', { name: '最低价' }), '10');
    await user.tab();
    await waitFor(() => expect(searchText()).toContain('currency=CNY'));

    await openSort(user);
    await user.keyboard('{ArrowUp}{Enter}');

    await waitFor(() => {
      expect(searchText()).not.toContain('sort=');
      expect(searchText()).not.toContain('currency=');
    });
    expect(latestInput()).toMatchObject({
      sort: 'newest',
      currency: undefined,
    });
  });

  it('falls back to a text link when a listing photo fails to load', async () => {
    listHarness.items = [listingWithPhoto(['https://example.com/broken.png'])];
    renderTrade();

    const img = document.querySelector('img[src="https://example.com/broken.png"]');
    if (!(img instanceof HTMLImageElement)) throw new Error('photo img is missing');
    fireEvent.error(img);

    const fallback = await screen.findByRole('link', { name: '图片 1' });
    expect(fallback).toHaveAttribute('href', 'https://example.com/broken.png');
    expect(document.querySelector('img[src="https://example.com/broken.png"]')).toBeNull();
  });

  it('falls back when a cached listing photo already has no natural width', () => {
    const imageProto = HTMLImageElement.prototype;
    const complete = Object.getOwnPropertyDescriptor(imageProto, 'complete');
    const naturalWidth = Object.getOwnPropertyDescriptor(imageProto, 'naturalWidth');
    Object.defineProperty(imageProto, 'complete', { configurable: true, get: () => true });
    Object.defineProperty(imageProto, 'naturalWidth', { configurable: true, get: () => 0 });
    try {
      listHarness.items = [listingWithPhoto(['https://example.com/cached.png'])];
      renderTrade();
      const fallback = screen.getByRole('link', { name: '图片 1' });
      expect(fallback).toHaveAttribute('href', 'https://example.com/cached.png');
      expect(document.querySelector('img[src="https://example.com/cached.png"]')).toBeNull();
    } finally {
      if (complete) Object.defineProperty(imageProto, 'complete', complete);
      if (naturalWidth) Object.defineProperty(imageProto, 'naturalWidth', naturalWidth);
    }
  });

  it('retries a failed load without the server message', async () => {
    const user = userEvent.setup();
    listHarness.isError = true;
    renderTrade();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('加载失败');
    expect(alert).not.toHaveTextContent('network down');
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(listHarness.refetch).toHaveBeenCalledTimes(1);
  });

  it('localizes the load error in English', async () => {
    listHarness.isError = true;
    rootStore.locale.setLocale('en-US');
    renderTrade();

    expect(await screen.findByText('Failed to load')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('加载失败')).not.toBeInTheDocument();
    expect(screen.queryByText('重试')).not.toBeInTheDocument();
    expect(screen.queryByText('network down')).not.toBeInTheDocument();
  });

  it('shows a dashed invalid-filter box for BAD_REQUEST and does not retry it', async () => {
    const user = userEvent.setup();
    listHarness.isError = true;
    listHarness.errorCode = 'BAD_REQUEST';
    listHarness.errorMessage = 'String must be kebab-case QA-INJECTED 400 BAD_REQUEST';
    renderTrade('?card=a%26b');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('筛选条件无效');
    expect(alert).toHaveClass(
      'rounded-lg',
      'border',
      'border-dashed',
      'border-neutral-300',
      'p-8',
      'text-center',
    );
    expect(alert.querySelector('p')).toHaveClass('font-medium', 'text-neutral-700');
    const clear = screen.getByRole('button', { name: '清除筛选' });
    expect(clear).toHaveClass('mt-4', 'h-10', 'border-neutral-300', 'bg-card');
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(screen.queryByText('加载失败')).not.toBeInTheDocument();
    expect(alert).not.toHaveTextContent('kebab');
    expect(alert).not.toHaveTextContent('400');
    expect(alert).not.toHaveTextContent('BAD_REQUEST');
    expect(alert).not.toHaveTextContent('QA-INJECTED');
    expect(screen.getByText('a&b')).toBeInTheDocument();

    const retry = listHarness.options.at(-1)?.retry;
    expect(retry).toEqual(expect.any(Function));
    expect(retry?.(0, { data: { code: 'BAD_REQUEST' } })).toBe(false);
    expect(retry?.(0, { data: { code: 'NOT_FOUND' } })).toBe(false);
    expect(retry?.(0, { data: { code: APP_ERROR_CODES.TOO_MANY_REQUESTS } })).toBe(true);
    expect(retry?.(0, { data: { code: 'INTERNAL_SERVER_ERROR' } })).toBe(true);
    expect(retry?.(1, { data: { code: 'INTERNAL_SERVER_ERROR' } })).toBe(false);
    expect(retry?.(0, {})).toBe(true);

    await user.click(clear);
    expect(searchText()).toBe('');
    expect(latestInput().cardSlug).toBeUndefined();
  });

  it('uses the English invalid-filter copy', () => {
    listHarness.isError = true;
    listHarness.errorCode = 'BAD_REQUEST';
    listHarness.errorMessage = 'QA-INJECTED';
    rootStore.locale.setLocale('en-US');
    renderTrade('?currency=CNY&min=-5');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("These filters aren't valid");
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByText('Failed to load')).not.toBeInTheDocument();
    expect(alert).not.toHaveTextContent('QA-INJECTED');
  });

  it.each([
    [APP_ERROR_CODES.TOO_MANY_REQUESTS, 'rate limited QA-INJECTED'],
    ['INTERNAL_SERVER_ERROR', 'Internal server error QA-INJECTED'],
  ])('keeps the retry box for %s', async (code, message) => {
    const user = userEvent.setup();
    listHarness.isError = true;
    listHarness.errorCode = code;
    listHarness.errorMessage = message;
    renderTrade('?card=a%26b');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('加载失败');
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.queryByText('筛选条件无效')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '清除筛选' })).not.toBeInTheDocument();
    expect(alert).not.toHaveTextContent('QA-INJECTED');
    expect(alert).not.toHaveTextContent(code);
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(listHarness.refetch).toHaveBeenCalledTimes(1);
  });

  it('shows no alert while listings load or after they succeed', () => {
    listHarness.isLoading = true;
    const loading = render(
      <MemoryRouter initialEntries={['/trade']}>
        <Routes>
          <Route path="/trade" element={<TradeListPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
    loading.unmount();

    listHarness.isLoading = false;
    listHarness.items = [listingWithPhoto([])];
    renderTrade();
    expect(screen.getByText('极光骑士')).toBeInTheDocument();
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
  });
});

function FromProbe() {
  const location = useLocation();
  const from =
    location.state && typeof location.state === 'object' && 'from' in location.state
      ? String((location.state as { from?: unknown }).from ?? '')
      : '';
  return <output aria-label="from">{from}</output>;
}

describe('TradeListPage contact and login return path (CH-250)', () => {
  beforeEach(() => {
    listHarness.inputs.length = 0;
    listHarness.options.length = 0;
    listHarness.items = [];
    listHarness.isError = false;
    listHarness.isLoading = false;
    listHarness.isFetching = false;
    listHarness.errorMessage = 'network down';
    listHarness.errorCode = null;
    listHarness.refetch.mockClear();
    rootStore.session.signOut();
    rootStore.locale.setLocale('zh-CN');
  });

  it('shows a sign-in link with the comment-section styles when contact is null', async () => {
    const user = userEvent.setup();
    listHarness.items = [{ ...listingWithPhoto([]), contact: null }];
    render(
      <MemoryRouter initialEntries={['/trade?kind=SELL&sort=price_asc']}>
        <Routes>
          <Route path="/trade" element={<TradeListPage />} />
          <Route path="/login" element={<FromProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    const link = screen.getByRole('link', { name: '登录后查看联系方式' });
    expect(link).toHaveClass(...CONTACT_SIGN_IN_LINK_CLASS.split(' '));
    expect(link.closest('dd')).not.toHaveClass('font-mono', 'text-neutral-800');
    expect(screen.queryByText('qa')).not.toBeInTheDocument();
    await user.click(link);
    expect(screen.getByLabelText('from')).toHaveTextContent('/trade?kind=SELL&sort=price_asc');
  });

  it('wraps the original contact in a mono span and shows a dash for a blank value', () => {
    listHarness.items = [{ ...listingWithPhoto([]), contact: 'wechat: alice' }];
    const shown = render(
      <MemoryRouter initialEntries={['/trade']}>
        <Routes>
          <Route path="/trade" element={<TradeListPage />} />
        </Routes>
      </MemoryRouter>,
    );
    const value = screen.getByText('wechat: alice');
    expect(value.tagName).toBe('SPAN');
    expect(value).toHaveClass('font-mono', 'text-neutral-800');
    shown.unmount();

    listHarness.items = [{ ...listingWithPhoto([]), contact: '   ' }];
    renderTrade();
    expect(screen.getByText('-')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '登录后查看联系方式' })).not.toBeInTheDocument();
  });

  it('renders no note row, label or second login link when note is null or blank (CH-250 §2-12)', () => {
    for (const note of [null, '', '   ', '\n\t ']) {
      listHarness.items = [{ ...listingWithPhoto([]), contact: null, note }];
      const view = renderTrade();
      expect(screen.queryByText('备注')).not.toBeInTheDocument();
      expect(view.container.querySelectorAll('dt')).toHaveLength(1);
      expect(view.container.querySelectorAll('dd')).toHaveLength(1);
      expect(screen.getAllByRole('link', { name: '登录后查看联系方式' })).toHaveLength(1);
      view.unmount();
    }
  });

  it('shows the note row with its label and line breaks when the note has text', () => {
    listHarness.items = [{ ...listingWithPhoto([]), note: '  第一行\n第二行  ' }];
    const view = renderTrade();
    expect(screen.getByText('备注')).toBeInTheDocument();
    const body = view.container.querySelector('dd.whitespace-pre-wrap');
    expect(body?.textContent).toBe('  第一行\n第二行  ');
  });

  it('keeps the current filters on the login-to-publish return path', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/trade?kind=SELL&sort=price_asc']}>
        <Routes>
          <Route path="/trade" element={<TradeListPage />} />
          <Route path="/login" element={<FromProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    await user.click(screen.getByRole('link', { name: '登录后即可发布意向' }));
    expect(screen.getByLabelText('from')).toHaveTextContent('/trade?kind=SELL&sort=price_asc');
  });
});

// Backlog item 38: moderation controls follow CH-218 §9 (isActiveAdmin, and only
// after auth.me returned for this page load).
describe('TradeListPage admin close by active admin (item 38)', () => {
  beforeEach(() => {
    rootStore.session.signOut();
    rootStore.locale.setLocale('zh-CN');
  });
  const cases: Array<
    [
      string,
      { id: string; username: string; role?: string; bannedAt?: string | null },
      boolean,
      boolean,
    ]
  > = [
    [
      'banned admin',
      { id: 'adm', username: 'adm', role: 'admin', bannedAt: '2026-12-01T00:00:00.000Z' },
      true,
      false,
    ],
    ['admin without bannedAt', { id: 'adm', username: 'adm', role: 'admin' }, true, false],
    [
      'active admin before auth.me returned',
      { id: 'adm', username: 'adm', role: 'admin', bannedAt: null },
      false,
      false,
    ],
    [
      'active admin after auth.me returned',
      { id: 'adm', username: 'adm', role: 'admin', bannedAt: null },
      true,
      true,
    ],
    ['normal user', { id: 'u3', username: 'charlie', role: 'user', bannedAt: null }, true, false],
  ];
  for (const [name, user, refreshed, shown] of cases) {
    it(`${name}: close on someone else's listing is ${shown ? 'shown' : 'hidden'}`, () => {
      listHarness.items = [listingWithPhoto([])];
      rootStore.session.signIn('jwt.token', user);
      if (refreshed) rootStore.session.markSessionRefreshed();
      renderTrade();
      const close = screen.queryByRole('button', { name: '关闭这条意向' });
      if (shown) expect(close).toBeInTheDocument();
      else expect(close).not.toBeInTheDocument();
    });
  }
});
