import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { rootStore } from '../stores/root-store';

type QueryState<T> = {
  data?: T;
  isLoading: boolean;
  isError: boolean;
  isSuccess: boolean;
  error: { data?: { code?: string }; message: string } | null;
  refetch: ReturnType<typeof vi.fn>;
};

type InfiniteState<T> = QueryState<{ pages: Array<{ items: T[]; nextCursor: string | null }> }> & {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: ReturnType<typeof vi.fn>;
};

type ListingFixture = {
  id: string;
  cardSlug: string;
  kind: 'SELL' | 'BUY';
  price: string | null;
  currency: string;
  imageUrls: string[];
  contact: string;
  note: string | null;
  status: 'OPEN' | 'CLOSED';
  createdAt: string;
  updatedAt: string;
  seller: { id: string; username: string };
};

type TopicFixture = {
  id: string;
  slug: string;
  title: string;
  replyCount: number;
  createdAt: string;
  safetyStatus?: 'pass' | 'review' | 'unchecked';
};

type CommentTargetFixture =
  | { kind: 'card'; slug: string; name: string; imageUrl: string | null }
  | { kind: 'series'; slug: string; title: string };

type CommentFixture = {
  id: string;
  body: string;
  createdAt: string;
  cardSlug: string | null;
  cardName: string | null;
  cardImageUrl: string | null;
  target: CommentTargetFixture;
};

function makeInfiniteState<T>(fn = vi.fn): InfiniteState<T> {
  return {
    data: { pages: [{ items: [], nextCursor: null }] },
    isLoading: false,
    isError: false,
    isSuccess: true,
    error: null,
    refetch: fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: fn(),
  };
}

const mock = vi.hoisted(() => {
  const makeState = () => ({
    data: { pages: [{ items: [], nextCursor: null }] },
    isLoading: false,
    isError: false,
    isSuccess: true,
    error: null,
    refetch: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  });

  return {
    mutateClose: vi.fn(),
    setInfiniteData: vi.fn(),
    meState: {
      isLoading: false,
      isError: false,
      isSuccess: true,
      error: null,
      refetch: vi.fn(),
    },
    listingState: makeState(),
    topicState: makeState(),
    commentState: makeState(),
    progressState: {
      data: { items: [] as Array<Record<string, unknown>> },
      isLoading: false,
      isPending: false,
      isFetching: false,
      isError: false,
      isSuccess: true,
      error: null as { data?: { appCode?: string }; message: string } | null,
      errorUpdateCount: 0,
      dataUpdatedAt: 1,
      refetch: vi.fn(),
    },
    listState: makeState(),
  };
});

const mutateClose = mock.mutateClose;
const setInfiniteData = mock.setInfiniteData;
const meState = mock.meState as QueryState<{
  id: string;
  email: string;
  username: string;
  role: string;
  createdAt: string;
  listingCount: number;
  listingTotalCount: number;
  topicCount: number;
  replyCount: number;
  commentCount: number;
}>;
const listingState = mock.listingState as InfiniteState<ListingFixture>;
const topicState = mock.topicState as InfiniteState<TopicFixture>;
const commentState = mock.commentState as InfiniteState<CommentFixture>;

function listing(id: string, status: 'OPEN' | 'CLOSED' = 'OPEN'): ListingFixture {
  return {
    id,
    cardSlug: `card-${id}`,
    kind: 'SELL',
    price: '12.00',
    currency: 'CNY',
    imageUrls: [],
    contact: 'wechat',
    note: null,
    status,
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    seller: { id: 'u1', username: 'alice' },
  };
}

function LoginProbe() {
  const location = useLocation();
  return <p data-testid="login-from">{String(location.state?.from ?? '')}</p>;
}

vi.mock('../lib/trpc', () => ({
  clearActiveQueryClient: vi.fn(),
  trpc: {
    auth: {
      signOutAll: {
        useMutation: () => ({
          mutate: vi.fn(),
          isPending: false,
        }),
      },
      requestEmailVerification: {
        useMutation: () => ({
          mutate: vi.fn(),
          isPending: false,
        }),
      },
    },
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
    users: {
      me: {
        useQuery: () => mock.meState,
      },
      myTopics: {
        useInfiniteQuery: () => mock.topicState,
      },
      myComments: {
        useInfiniteQuery: () => mock.commentState,
      },
    },
    collection: {
      progress: {
        useQuery: () => mock.progressState,
      },
      list: {
        useInfiniteQuery: () => mock.listState,
      },
    },
    listings: {
      mine: {
        useInfiniteQuery: () => mock.listingState,
        setInfiniteData: mock.setInfiniteData,
      },
      close: {
        useMutation: ({
          onSuccess,
          onError,
        }: {
          onSuccess?: () => void;
          onError?: (error: { data?: { code?: string } }) => void;
        }) => ({
          mutate: (input: unknown) => mock.mutateClose(input, { onSuccess, onError }),
          isPending: false,
        }),
      },
    },
    useUtils: () => ({
      listings: {
        mine: {
          setInfiniteData: (
            input: unknown,
            updater: (data: typeof mock.listingState.data) => typeof mock.listingState.data,
          ) => {
            mock.setInfiniteData(input, updater);
            mock.listingState.data = updater(mock.listingState.data);
          },
        },
      },
    }),
  },
}));

import { MePage } from './me';

function renderMe(initialEntry = '/me') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/me" element={<MePage />} />
        <Route path="/login" element={<LoginProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  rootStore.locale.setLocale('zh-CN');
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.matchMedia = vi.fn().mockReturnValue({ matches: true });
  window.sessionStorage.removeItem('cardhub:legacyPasswordLater');
  rootStore.session.signOut();
  rootStore.session.signIn('token', { id: 'u1', username: 'alice', role: 'user' });

  meState.data = {
    id: 'u1',
    email: 'alice@cardhub.test',
    username: 'alice',
    role: 'user',
    createdAt: '2026-05-01T00:00:00.000Z',
    listingCount: 1,
    listingTotalCount: 3,
    topicCount: 2,
    replyCount: 5,
    commentCount: 4,
  };
  meState.isLoading = false;
  meState.isError = false;
  meState.isSuccess = true;
  meState.error = null;
  meState.refetch.mockReset();

  Object.assign(mock.progressState, {
    data: { items: [] },
    isLoading: false,
    isPending: false,
    isFetching: false,
    isError: false,
    isSuccess: true,
    error: null,
    errorUpdateCount: 0,
    dataUpdatedAt: 1,
  });
  mock.progressState.refetch.mockReset();
  Object.assign(mock.listState, makeInfiniteState());
  Object.assign(listingState, makeInfiniteState<ListingFixture>());
  listingState.data = {
    pages: [{ items: [listing('1'), listing('2', 'CLOSED')], nextCursor: null }],
  };
  Object.assign(topicState, makeInfiniteState<TopicFixture>());
  topicState.data = {
    pages: [
      {
        items: [
          {
            id: 'topic-1',
            slug: 'topic-one',
            title: 'Topic one',
            replyCount: 6,
            createdAt: '2026-05-02T00:00:00.000Z',
          },
        ],
        nextCursor: null,
      },
    ],
  };
  Object.assign(commentState, makeInfiniteState<CommentFixture>());
  commentState.data = {
    pages: [
      {
        items: [
          {
            id: 'comment-1',
            body: 'Great card',
            cardSlug: 'aurora-knight',
            cardName: 'Aurora Knight',
            cardImageUrl: 'https://img.cardhub.test/a.jpg',
            target: {
              kind: 'card',
              slug: 'aurora-knight',
              name: 'Aurora Knight',
              imageUrl: 'https://img.cardhub.test/a.jpg',
            },
            createdAt: '2026-05-03T00:00:00.000Z',
          },
        ],
        nextCursor: null,
      },
    ],
  };
  mutateClose.mockReset();
  mutateClose.mockImplementation((_input, { onSuccess }) => {
    onSuccess?.();
  });
  setInfiniteData.mockReset();
});

describe('MePage', () => {
  it('redirects anonymous users to login with the hash in state.from', () => {
    rootStore.session.signOut();

    renderMe('/me?tab=1#me-comments');

    expect(screen.getByTestId('login-from')).toHaveTextContent('/me?tab=1#me-comments');
  });

  it('sets the document title from the shared me.title copy', async () => {
    renderMe();
    expect(document.title).toBe('个人中心 · Cardhub');

    act(() => {
      rootStore.locale.setLocale('en-US');
    });
    await waitFor(() => {
      expect(document.title).toBe('My account · Cardhub');
    });
  });

  it('uses listingTotalCount for overview and listing anchor counts', () => {
    renderMe();

    expect(screen.getByRole('heading', { name: '@alice' })).toBeInTheDocument();
    expect(screen.getAllByText('交易意向')[0]?.nextElementSibling).toHaveTextContent('3');
    expect(screen.getByRole('link', { name: '我的意向3' })).toBeInTheDocument();
  });

  it('names the loading overview without a prohibited aria-label', async () => {
    meState.isLoading = true;
    meState.isSuccess = false;

    renderMe();

    const section = document.getElementById('me-overview');
    expect(section).not.toHaveAttribute('role');
    expect(section).toHaveAttribute('aria-labelledby', 'me-overview-title');
    expect(section).not.toHaveAttribute('aria-label');
    expect(screen.getByRole('region', { name: '加载中' })).toBe(section);
    const title = document.getElementById('me-overview-title');
    expect(title).toHaveTextContent('加载中');
    expect(title).toHaveClass('sr-only');
    expect(section?.querySelector('[aria-label]')).toBeNull();

    const results = await axe.run(section ?? document.body, {
      runOnly: { type: 'rule', values: ['aria-prohibited-attr'] },
    });
    expect(results.violations).toEqual([]);

    act(() => {
      rootStore.locale.setLocale('en-US');
    });
    expect(document.getElementById('me-overview-title')).toHaveTextContent('Loading');
  });

  it('renders independent loading, empty, and error states by section', () => {
    meState.isLoading = true;
    meState.isSuccess = false;
    listingState.data = { pages: [{ items: [], nextCursor: null }] };
    topicState.isError = true;
    topicState.isSuccess = false;
    topicState.error = { message: 'boom' };
    commentState.data = { pages: [{ items: [], nextCursor: null }] };

    renderMe();

    expect(screen.getByLabelText('个人中心分区')).toBeInTheDocument();
    expect(screen.getByText('你还没有发布过交易意向')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('加载失败');
    expect(screen.getByText('你还没有发表过评论')).toBeInTheDocument();
  });

  it('keeps loaded listing pages, marks a listing closed, and focuses the success notice', async () => {
    const user = userEvent.setup();
    listingState.data = {
      pages: [
        { items: [listing('1')], nextCursor: '1' },
        { items: [listing('2')], nextCursor: null },
      ],
    };

    renderMe();

    await user.click(screen.getAllByRole('button', { name: '关闭这条意向' })[0]!);
    await user.click(screen.getByRole('button', { name: '关闭意向' }));

    expect(setInfiniteData).toHaveBeenCalledWith({ limit: 10 }, expect.any(Function));
    expect(screen.getByText('card-2')).toBeInTheDocument();
    expect(screen.getAllByText('已关闭').length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
  });

  it('refocuses the success notice after closing two listings in a row', async () => {
    const user = userEvent.setup();
    listingState.data = {
      pages: [{ items: [listing('1'), listing('2')], nextCursor: null }],
    };

    renderMe();

    await user.click(screen.getAllByRole('button', { name: '关闭这条意向' })[0]!);
    await user.click(screen.getByRole('button', { name: '关闭意向' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());

    await user.click(screen.getByRole('button', { name: '关闭这条意向' }));
    await user.click(screen.getByRole('button', { name: '关闭意向' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
    expect(document.body).not.toHaveFocus();
    expect(setInfiniteData).toHaveBeenCalledTimes(2);
  });

  it('keeps focus on load-more when more pages remain', async () => {
    const user = userEvent.setup();
    listingState.hasNextPage = true;
    listingState.data = { pages: [{ items: [listing('1')], nextCursor: '1' }] };
    listingState.fetchNextPage.mockResolvedValueOnce({
      isError: false,
      hasNextPage: true,
      data: listingState.data,
    });

    renderMe();

    const button = screen.getByRole('button', { name: '加载更多' });
    await user.click(button);

    await waitFor(() => expect(button).toHaveFocus());
  });

  it('focuses the first newly loaded row when the final page is loaded', async () => {
    const user = userEvent.setup();
    listingState.hasNextPage = true;
    listingState.data = { pages: [{ items: [listing('1')], nextCursor: '1' }] };
    listingState.fetchNextPage.mockImplementationOnce(async () => {
      listingState.hasNextPage = false;
      listingState.data = {
        pages: [
          { items: [listing('1')], nextCursor: '1' },
          { items: [listing('2')], nextCursor: null },
        ],
      };
      return { isError: false, hasNextPage: false, data: listingState.data };
    });

    renderMe();

    await user.click(screen.getByRole('button', { name: '加载更多' }));

    expect(await screen.findByText('card-2')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('card-2').closest('li')).toHaveFocus());
  });

  it('links a series comment to the series page and uses the gradient placeholder', () => {
    commentState.data = {
      pages: [
        {
          items: [
            {
              id: 'comment-series',
              body: 'Great series',
              cardSlug: null,
              cardName: null,
              cardImageUrl: null,
              target: { kind: 'series', slug: 'sky-dawn', title: '天穹黎明' },
              createdAt: '2026-05-04T00:00:00.000Z',
            },
          ],
          nextCursor: null,
        },
      ],
    };

    renderMe();

    const link = screen.getByRole('link', { name: '天穹黎明' });
    expect(link).toHaveAttribute('href', '/series/sky-dawn');
    expect(link.closest('li')?.querySelector('img')).toBeNull();
    expect(screen.getByText('Great series')).toBeInTheDocument();
  });

  it('reaches /me from the avatar menu and rings the avatar while on /me', async () => {
    const user = userEvent.setup();
    renderMe();

    const avatar = screen.getByRole('button', { name: '@alice 的个人中心' });
    expect(avatar).toHaveClass('ring-2', 'ring-brand-500');
    await user.click(avatar);
    const me = within(document.getElementById('account-menu') as HTMLElement).getByRole('link', {
      name: '个人中心',
    });
    expect(me).toHaveAttribute('href', '/me');
    expect(me).toHaveAttribute('aria-current', 'page');
  });

  it('moves focus to the target h2 when an anchor is clicked', async () => {
    const user = userEvent.setup();
    renderMe();

    await user.click(screen.getByRole('link', { name: '我的评论4' }));

    await waitFor(() => expect(screen.getByRole('heading', { name: '我的评论 4' })).toHaveFocus());
  });

  it('adds account security as the fourth anchor without a count', () => {
    renderMe();

    const link = screen.getByRole('link', { name: '账号安全' });
    expect(link).toHaveAttribute('href', '#me-security');
    expect(link.textContent).toBe('账号安全');
    expect(screen.getByRole('heading', { name: '账号安全' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '修改密码' })).toHaveAttribute('href', '/me/password');
    expect(screen.getByRole('button', { name: '退出所有设备' })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: /旧版安全规则/ })).not.toBeInTheDocument();
  });

  it('shows the legacy password hint on account security and hides the banner after Later', async () => {
    const user = userEvent.setup();
    rootStore.session.signIn('token', {
      id: 'u1',
      username: 'alice',
      role: 'user',
      passwordChangeRecommended: true,
    });
    renderMe();

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent(
      '你的密码是在旧版安全规则下设置的，建议修改一次密码，让账号得到完整保护。',
    );
    expect(banner).toHaveClass('border-amber-300', 'bg-warning-soft', 'text-amber-900');
    expect(banner).not.toHaveAttribute('role', 'alert');
    expect(screen.getByRole('link', { name: '去修改密码' })).toHaveAttribute(
      'href',
      '/me/password',
    );

    const security = document.getElementById('me-security');
    if (!security) throw new Error('missing #me-security');
    expect(
      within(security).getByText('建议修改密码：你的密码是在旧版安全规则下设置的。'),
    ).toHaveClass('text-amber-900');
    expect(within(security).queryByRole('button', { name: '稍后' })).not.toBeInTheDocument();
    expect(within(security).getByRole('link', { name: '修改密码' })).toHaveClass('bg-brand-600');

    await user.click(screen.getByRole('button', { name: '稍后' }));
    expect(screen.queryByText(/旧版安全规则下设置的，建议修改一次密码/)).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem('cardhub:legacyPasswordLater')).toBe('1');
    expect(document.getElementById('main')).toHaveFocus();
    expect(
      within(security).getByText('建议修改密码：你的密码是在旧版安全规则下设置的。'),
    ).toBeInTheDocument();
  });

  it('focuses the password success notice from the change-password redirect', async () => {
    render(
      <MemoryRouter initialEntries={[{ pathname: '/me', state: { notice: 'passwordChanged' } }]}>
        <Routes>
          <Route path="/me" element={<MePage />} />
        </Routes>
      </MemoryRouter>,
    );

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('密码已修改，其他设备已退出登录。');
    await waitFor(() => expect(notice).toHaveFocus());
  });
});

describe('MePage review tag (CH-253 §10)', () => {
  it('puts the tag after the title link, outside it (253-11, 253-12)', () => {
    if (!topicState.data) throw new Error('fixture missing');
    topicState.data = {
      pages: [
        {
          items: [
            {
              id: 'topic-r',
              slug: 'topic-review',
              title: 'Review mine',
              replyCount: 0,
              createdAt: '2026-05-02T00:00:00.000Z',
              safetyStatus: 'review',
            },
            {
              id: 'topic-p',
              slug: 'topic-pass',
              title: 'Pass mine',
              replyCount: 0,
              createdAt: '2026-05-02T00:00:00.000Z',
              safetyStatus: 'pass',
            },
          ],
          nextCursor: null,
        },
      ],
    };
    renderMe();

    const link = screen.getByRole('link', { name: 'Review mine' });
    const tag = screen.getByText('审核中');
    expect(link.contains(tag)).toBe(false);
    expect(link.nextElementSibling).toBe(tag);
    expect(link.closest('li')?.contains(tag)).toBe(true);
    expect(screen.getAllByText('审核中')).toHaveLength(1);
  });
});
