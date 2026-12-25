import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { rootStore } from '../stores/root-store';
import { SAMPLE_F, expectSampleFDom, sampleFRoots } from '../../test/ch223-sample';

const topicInvalidate = vi.fn();
const topicsListInvalidate = vi.fn();
const repliesInvalidate = vi.fn();
const repliesListFetch = vi.fn();
const createReplyMutate = vi.fn();
const deleteReplyMutate = vi.fn();
const deleteTopicMutate = vi.fn();
const setPinnedMutate = vi.fn();
let setPinnedIsPending = false;
const fetchNextPage = vi.fn();
const repliesReset = vi.fn();
const topicSetData = vi.fn();
const repliesSetInfiniteData = vi.fn();
const repliesQueryInputs: Array<{ topicId: string; limit: number }> = [];
let latestInitialCursor: string | undefined;

interface ReplyFixture {
  id: string;
  body: string;
  createdAt: string;
  author: { id: string; username: string };
  safetyStatus: 'pass' | 'review' | 'risky' | 'unchecked' | 'blocked';
  blockedReason?: 'text' | 'image' | 'text_and_image' | null;
}

function makeReply(index: number): ReplyFixture {
  return {
    id: `reply-${String(index).padStart(2, '0')}`,
    body: `Reply ${index}`,
    createdAt: `2026-05-01T00:${String(index).padStart(2, '0')}:00.000Z`,
    author: { id: `user-${index}`, username: `user${index}` },
    safetyStatus: 'pass',
  };
}

const replies = Array.from({ length: 45 }, (_, index) => makeReply(index + 1));
let availableReplies = replies;

const topicState: {
  isLoading: boolean;
  isError: boolean;
  error: { message: string; data?: { code?: string } } | null;
  data:
    | {
        id: string;
        slug: string;
        title: string;
        body: string;
        pinned: boolean;
        editedAt: string | null;
        createdAt: string;
        updatedAt: string;
        editableUntil: string;
        serverNow: string;
        author: { id: string; username: string };
        replyCount: number;
        replies: ReplyFixture[];
        replyNextCursor: string | null;
        safetyStatus?: 'pass' | 'review' | 'unchecked' | 'blocked';
      }
    | undefined;
} = {
  isLoading: false,
  isError: false,
  error: null,
  data: undefined,
};

const repliesQueryState = {
  data: {
    pages: [] as Array<{ items: ReplyFixture[]; nextCursor: string | null }>,
    pageParams: [] as Array<string | undefined>,
  },
  cursor: undefined as string | undefined,
  hasNextPage: true,
  isFetchingNextPage: false,
  isLoading: false,
  isFetching: false,
  isSuccess: true,
  isFetchNextPageError: false,
};

function nextReplyPage(cursor: string | undefined) {
  const startIndex = cursor ? availableReplies.findIndex((reply) => reply.id === cursor) + 1 : 0;
  const safeStartIndex = startIndex > 0 ? startIndex : 0;
  const items = availableReplies.slice(safeStartIndex, safeStartIndex + 20);
  return {
    items,
    nextCursor: safeStartIndex + items.length < availableReplies.length ? items.at(-1)!.id : null,
  };
}

// React Query v5 refetches an infinite query with the cursors stored in
// `pageParams`, not the latest `initialCursor`. This mock replays that, so
// the cursor-delete test fails if `removeReplyFromCache` leaves a deleted id
// in `pageParams`.
function refetchLoadedReplyPages() {
  if (repliesQueryState.data.pageParams.length === 0) return;
  const pages = repliesQueryState.data.pageParams.map((pageParam) => nextReplyPage(pageParam));
  repliesQueryState.data = {
    pages,
    pageParams: repliesQueryState.data.pageParams,
  };
  repliesQueryState.hasNextPage = Boolean(pages.at(-1)?.nextCursor);
}

vi.mock('../lib/trpc', () => ({
  clearActiveQueryClient: vi.fn(),
  trpc: {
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
    forum: {
      topics: {
        bySlug: {
          useQuery: () => topicState,
        },
        delete: {
          useMutation: (handlers: {
            onSuccess?: () => void | Promise<void>;
            onError?: (error: { data?: { code?: string } }) => void | Promise<void>;
          }) => ({
            mutate: (input: unknown) => deleteTopicMutate(input, handlers),
            isPending: false,
          }),
        },
        setPinned: {
          useMutation: ({
            onSuccess,
            onError,
          }: {
            onSuccess?: (topic: { pinned: boolean }) => void | Promise<void>;
            onError?: (error: { data?: { code?: string } }) => void;
          }) => ({
            mutate: (input: unknown) => setPinnedMutate(input, { onSuccess, onError }),
            isPending: setPinnedIsPending,
          }),
        },
        list: {
          invalidate: vi.fn(),
        },
      },
      replies: {
        list: {
          useInfiniteQuery: (
            input: { topicId: string; limit: number },
            options: { initialCursor?: string },
          ) => {
            repliesQueryInputs.push(input);
            latestInitialCursor = options.initialCursor;
            if (repliesQueryState.data.pages.length === 0) {
              repliesQueryState.cursor = options.initialCursor;
            }
            return {
              ...repliesQueryState,
              fetchNextPage,
            };
          },
        },
        create: {
          useMutation: ({
            onSuccess,
            onError,
          }: {
            onSuccess?: (reply: ReplyFixture) => void | Promise<void>;
            onError?: (error: {
              message?: string;
              data?: { code?: string; appCode?: string };
            }) => void;
          }) => ({
            mutate: (input: unknown) => createReplyMutate(input, { onSuccess, onError }),
            isPending: false,
          }),
        },
        delete: {
          useMutation: ({
            onSuccess,
            onError,
          }: {
            onSuccess?: (data: { ok: boolean }, variables: { id: string }) => void;
            onError?: (error: { data?: { code?: string } }, variables: { id: string }) => void;
          }) => ({
            mutate: (input: { id: string }) => deleteReplyMutate(input, { onSuccess, onError }),
          }),
        },
      },
    },
    reports: {
      create: {
        useMutation: () => ({
          mutate: vi.fn(),
          isPending: false,
        }),
      },
    },
    useUtils: () => ({
      forum: {
        topics: {
          bySlug: {
            invalidate: topicInvalidate,
            setData: topicSetData,
          },
          list: { invalidate: topicsListInvalidate },
        },
        replies: {
          list: {
            invalidate: repliesInvalidate,
            reset: repliesReset,
            setInfiniteData: repliesSetInfiniteData,
            fetch: (...args: unknown[]) => repliesListFetch(...args),
          },
        },
      },
    }),
  },
}));

import { ForumDetailPage } from './forum-detail';

function ForumLanding() {
  const location = useLocation();
  return (
    <div>forum notice: {(location.state as { notice?: string } | null)?.notice ?? 'none'}</div>
  );
}

function replyRow(text: string): HTMLElement {
  const row = screen.getByText(text).closest('li');
  if (!row) throw new Error(`${text} is not in a reply row`);
  return row;
}

function repliesSection(): HTMLElement {
  const heading = screen.getByRole('heading', { name: /^回帖（/ });
  const section = heading.closest('section');
  if (!section) throw new Error('回帖区块不存在');
  return section;
}

function loadMoreButton(): HTMLElement {
  const list = within(repliesSection()).getByRole('list');
  const row = list.nextElementSibling;
  if (!(row instanceof HTMLElement)) throw new Error('加载更多回帖不在列表后面的那一行');
  return within(row).getByRole('button', { name: '加载更多回帖' });
}

function postReplyButton(): HTMLElement {
  const form = screen.getByLabelText('撰写回帖').closest('form');
  if (!form) throw new Error('回帖表单不存在');
  return within(form).getByRole('button', { name: '发布回帖' });
}

function renderPage(path = '/forum/test-topic') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/forum/:slug" element={<ForumDetailPage />} />
        <Route path="/forum" element={<ForumLanding />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  rootStore.session.signOut();
  topicInvalidate.mockClear();
  topicsListInvalidate.mockReset();
  topicsListInvalidate.mockResolvedValue(undefined);
  repliesListFetch.mockReset();
  repliesInvalidate.mockReset();
  repliesInvalidate.mockImplementation(async () => {
    refetchLoadedReplyPages();
  });
  repliesReset.mockReset();
  repliesReset.mockImplementation(() => {
    repliesQueryState.cursor = latestInitialCursor;
    repliesQueryState.data = { pages: [], pageParams: [] };
    repliesQueryState.hasNextPage = Boolean(latestInitialCursor);
  });
  topicSetData.mockReset();
  topicSetData.mockImplementation((_input, updater) => {
    topicState.data = typeof updater === 'function' ? updater(topicState.data) : updater;
  });
  repliesSetInfiniteData.mockReset();
  repliesSetInfiniteData.mockImplementation((_input, updater) => {
    repliesQueryState.data =
      typeof updater === 'function' ? updater(repliesQueryState.data) : updater;
    repliesQueryState.hasNextPage = Boolean(repliesQueryState.data.pages.at(-1)?.nextCursor);
  });
  createReplyMutate.mockReset();
  createReplyMutate.mockImplementation((_input, handlers) => {
    const created: ReplyFixture = {
      id: 'reply-new',
      body: 'new reply',
      createdAt: '2026-05-01T00:50:00.000Z',
      author: { id: 'user-current', username: 'alice' },
      safetyStatus: 'pass',
    };
    availableReplies = [...availableReplies, created];
    return handlers.onSuccess?.(created);
  });
  deleteReplyMutate.mockReset();
  deleteReplyMutate.mockImplementation((input, handlers) => {
    availableReplies = availableReplies.filter((reply) => reply.id !== input.id);
    handlers.onSuccess?.({ ok: true }, input);
  });
  deleteTopicMutate.mockReset();
  deleteTopicMutate.mockImplementation((_input, handlers) => handlers.onSuccess?.());
  setPinnedMutate.mockReset();
  setPinnedIsPending = false;
  fetchNextPage.mockReset();
  repliesQueryInputs.length = 0;
  latestInitialCursor = undefined;
  availableReplies = replies;
  fetchNextPage.mockImplementation(async () => {
    const cursor = repliesQueryState.data.pages.at(-1)?.nextCursor ?? repliesQueryState.cursor;
    const page = nextReplyPage(cursor);
    repliesQueryState.data = {
      pages: [...repliesQueryState.data.pages, page],
      pageParams: [...repliesQueryState.data.pageParams, cursor],
    };
    repliesQueryState.hasNextPage = Boolean(page.nextCursor);
    return { data: repliesQueryState.data };
  });
  topicState.isLoading = false;
  topicState.isError = false;
  topicState.error = null;
  topicState.data = {
    id: '00000000-0000-0000-0000-000000000001',
    slug: 'test-topic',
    title: 'Test topic',
    body: 'Topic body',
    pinned: false,
    editedAt: null,
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    editableUntil: new Date(Date.now() + 5 * 60_000).toISOString(),
    serverNow: new Date().toISOString(),
    author: { id: 'author-1', username: 'author' },
    replyCount: 45,
    replies: replies.slice(0, 20),
    replyNextCursor: replies[19]!.id,
  };
  repliesQueryState.cursor = undefined;
  repliesQueryState.data = { pages: [], pageParams: [] };
  repliesQueryState.hasNextPage = true;
  repliesQueryState.isFetchingNextPage = false;
  repliesQueryState.isLoading = false;
  repliesQueryState.isFetching = false;
  repliesQueryState.isSuccess = true;
  repliesQueryState.isFetchNextPageError = false;
});

describe('ForumDetailPage hash target', () => {
  const inCommentsHint = '没能直接跳到这条回复，它在下面的评论里。';
  const legalParent = '11111111-1111-4111-8111-111111111111';

  it.each(['not-a-uuid', ''] as const)(
    'shows the in-comments hint when parentId is %j',
    async (value) => {
      renderPage(`/forum/test-topic?parentId=${value}`);
      const hint = await screen.findByText(inCommentsHint);
      expect(hint.closest('[role="status"]')).not.toBeNull();
      expect(document.getElementById('forum-replies-title')).toHaveFocus();
      expect(repliesListFetch).not.toHaveBeenCalled();
    },
  );

  it.each(['', `?parentId=${legalParent}`] as const)(
    'does not hint when parentId is absent or a uuid (%j)',
    (search) => {
      renderPage(`/forum/test-topic${search}`);
      expect(screen.queryByText(inCommentsHint)).not.toBeInTheDocument();
    },
  );

  it('degrades an illegal reply hash onto the replies title', async () => {
    renderPage('/forum/test-topic#reply-garbage');

    const hint = await screen.findByText('没能直接跳到这条回复，它在下面的评论里。');
    expect(hint.closest('[role="status"]')).not.toBeNull();
    expect(document.getElementById('forum-replies-title')).toHaveFocus();
    expect(repliesListFetch).not.toHaveBeenCalled();
  });

  it('keeps a mounted status and an all-comments link when the reply is gone', async () => {
    const replyId = '2a9b89a4-c6f5-4a1c-9e1f-12bb89a4c6f5';
    repliesListFetch.mockResolvedValue({ items: [], nextCursor: null });
    renderPage(`/forum/test-topic#reply-${replyId}`);

    const statuses = screen.getAllByRole('status');
    expect(statuses.some((node) => node.textContent === '')).toBe(true);
    const link = await screen.findByRole('link', { name: '查看全部回帖' });
    expect(link).toHaveAttribute('href', '#forum-replies-title');
    expect(statusByForum()).toHaveTextContent('这条回复可能已被删除或折叠。');
    const title = document.getElementById('forum-replies-title');
    if (!(title instanceof HTMLElement)) throw new Error('回帖标题不存在');
    expect(title).toHaveFocus();
    title.blur();
    await userEvent.setup().click(link);
    expect(title).toHaveFocus();
    expect(repliesListFetch).toHaveBeenCalledWith({
      topicId: topicState.data?.id,
      aroundId: replyId,
      limit: 20,
    });
  });

  it('sorts an around page into the loaded replies and drops the duplicate', async () => {
    const earlyId = '2a9b89a4-c6f5-4a1c-9e1f-12bb89a4c6f5';
    repliesListFetch.mockResolvedValue({
      items: [
        {
          id: earlyId,
          body: 'Earlier anchored reply',
          createdAt: '2026-04-01T00:00:00.000Z',
          author: { id: 'user-x', username: 'ada' },
          safetyStatus: 'pass',
        },
        {
          id: 'reply-01',
          body: 'Reply 1',
          createdAt: '2026-05-01T00:01:00.000Z',
          author: { id: 'user-1', username: 'user1' },
          safetyStatus: 'pass',
        },
      ],
      nextCursor: null,
    });
    renderPage(`/forum/test-topic#reply-${earlyId}`);

    expect(await screen.findByText('Earlier anchored reply')).toBeInTheDocument();
    const items = within(repliesSection()).getAllByRole('listitem');
    const early = items.findIndex((item) => item.textContent?.includes('Earlier anchored reply'));
    const first = items.findIndex((item) => item.textContent?.includes('Reply 1'));
    expect(early).toBeGreaterThanOrEqual(0);
    expect(early).toBeLessThan(first);
    expect(screen.getAllByText('Reply 1')).toHaveLength(1);
  });
});

function statusByForum() {
  const status = screen
    .getAllByRole('status')
    .find((node) => (node.textContent ?? '').includes('这条回复可能已被删除或折叠。'));
  if (!status) throw new Error('没有论坛退化提示');
  return status;
}

describe('ForumDetailPage replies pagination', () => {
  it('renders the first 20 replies and loads 41 replies across two clicks', async () => {
    const user = userEvent.setup({ delay: null });
    renderPage();

    expect(screen.getByText('Reply 1')).toBeInTheDocument();
    expect(replyRow('Reply 1')).toHaveAttribute('id', 'reply-reply-01');
    expect(screen.getByText('Reply 20')).toBeInTheDocument();
    expect(screen.queryByText('Reply 21')).not.toBeInTheDocument();

    await user.click(loadMoreButton());

    expect(await screen.findByText('Reply 21')).toBeInTheDocument();
    expect(screen.getByText('Reply 40')).toBeInTheDocument();
    expect(screen.queryByText('Reply 41')).not.toBeInTheDocument();
    expect(screen.getAllByText(/^Reply \d+$/)).toHaveLength(40);

    await user.click(loadMoreButton());

    expect(await screen.findByText('Reply 41')).toBeInTheDocument();
    expect(screen.getByText('已显示全部回帖')).toBeInTheDocument();
    expect(screen.getAllByText(/^Reply \d+$/)).toHaveLength(45);
    expect(fetchNextPage).toHaveBeenCalledTimes(2);
  });

  it('uses the refreshed inline cursor after deleting the previous cursor reply', async () => {
    const user = userEvent.setup({ delay: null });
    const view = renderPage();

    await user.click(loadMoreButton());
    expect(await screen.findByText('Reply 30')).toBeInTheDocument();

    availableReplies = replies.filter((reply) => reply.id !== replies[19]!.id);
    topicState.data = {
      ...topicState.data!,
      replyCount: availableReplies.length,
      replies: availableReplies.slice(0, 20),
      replyNextCursor: availableReplies[19]!.id,
    };
    view.rerender(
      <MemoryRouter initialEntries={['/forum/test-topic']}>
        <Routes>
          <Route path="/forum/:slug" element={<ForumDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(latestInitialCursor).toBe('reply-21');
      expect(repliesReset).toHaveBeenCalled();
    });
    await user.click(loadMoreButton());
    view.rerender(
      <MemoryRouter initialEntries={['/forum/test-topic']}>
        <Routes>
          <Route path="/forum/:slug" element={<ForumDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Reply 22')).toBeInTheDocument();
    expect(screen.getByText('Reply 30')).toBeInTheDocument();
    expect(screen.queryByText('Reply 20')).not.toBeInTheDocument();
  });

  it('keeps loaded reply pages expanded after deleting an inline non-cursor reply', async () => {
    rootStore.session.signIn('jwt.token', { id: 'user-5', username: 'user5' });
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.click(loadMoreButton());
    expect(await screen.findByText('Reply 21')).toBeInTheDocument();

    const row = within(replyRow('Reply 5'));
    await user.click(row.getByRole('button', { name: '删除 @user5 的回帖' }));
    expect(row.getByRole('button', { name: '取消' })).toHaveFocus();
    await user.click(row.getByRole('button', { name: '删除' }));

    await waitFor(() => expect(screen.queryByText('Reply 5')).not.toBeInTheDocument());
    expect(screen.getByText('Reply 21')).toBeInTheDocument();
    expect(screen.getByText('Reply 40')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '回帖（44）' })).toBeInTheDocument();
  });

  it('removes a deleted reply from an already loaded pagination page', async () => {
    rootStore.session.signIn('jwt.token', {
      id: 'admin-1',
      username: 'admin',
      role: 'admin',
      bannedAt: null,
    });
    rootStore.session.markSessionRefreshed();
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.click(loadMoreButton());
    expect(await screen.findByText('Reply 25')).toBeInTheDocument();

    const row = within(replyRow('Reply 25'));
    await user.click(row.getByRole('button', { name: '删除 @user25 的回帖' }));
    await user.click(row.getByRole('button', { name: '删除' }));

    await waitFor(() => expect(screen.queryByText('Reply 25')).not.toBeInTheDocument());
    expect(screen.getByText('Reply 21')).toBeInTheDocument();
    expect(screen.getByText('Reply 40')).toBeInTheDocument();
    expect(screen.getByText('回帖已删除')).toHaveFocus();
  });

  it('can load more replies after deleting the current reply cursor', async () => {
    rootStore.session.signIn('jwt.token', {
      id: 'admin-1',
      username: 'admin',
      role: 'admin',
      bannedAt: null,
    });
    rootStore.session.markSessionRefreshed();
    const user = userEvent.setup({ delay: null });
    renderPage();

    const row = within(replyRow('Reply 20'));
    await user.click(row.getByRole('button', { name: '删除 @user20 的回帖' }));
    await user.click(row.getByRole('button', { name: '删除' }));

    await waitFor(() => expect(screen.queryByText('Reply 20')).not.toBeInTheDocument());
    await user.click(loadMoreButton());

    expect(await screen.findByText('Reply 21')).toBeInTheDocument();
    expect(screen.getByText('Reply 40')).toBeInTheDocument();
  });

  it('keeps refetched pages after deleting the cursor reply and posting a reply', async () => {
    rootStore.session.signIn('jwt.token', {
      id: 'admin-1',
      username: 'admin',
      role: 'admin',
      bannedAt: null,
    });
    rootStore.session.markSessionRefreshed();
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.click(loadMoreButton());
    expect(await screen.findByText('Reply 40')).toBeInTheDocument();

    const cursorRow = within(replyRow('Reply 20'));
    await user.click(cursorRow.getByRole('button', { name: '删除 @user20 的回帖' }));
    await user.click(cursorRow.getByRole('button', { name: '删除' }));

    await waitFor(() => expect(screen.queryByText('Reply 20')).not.toBeInTheDocument());
    expect(repliesQueryState.data.pageParams).toEqual(['reply-19']);

    await user.type(screen.getByLabelText('撰写回帖'), 'new reply');
    await user.click(postReplyButton());

    await waitFor(() => {
      expect(fetchNextPage).toHaveBeenCalledTimes(2);
    });

    const cachedReplyIds = repliesQueryState.data.pages.flatMap((page) =>
      page.items.map((reply) => reply.id),
    );
    expect(cachedReplyIds).toEqual(
      expect.arrayContaining(['reply-21', 'reply-40', 'reply-45', 'reply-new']),
    );
    expect(new Set(cachedReplyIds).size).toBe(cachedReplyIds.length);
  });

  it('returns focus to the reply delete button on Escape and on delete failure', async () => {
    rootStore.session.signIn('jwt.token', { id: 'user-1', username: 'user1' });
    deleteReplyMutate.mockImplementation((input, handlers) => {
      handlers.onError?.({ data: { code: 'FORBIDDEN' } }, input);
    });
    const user = userEvent.setup({ delay: null });
    renderPage();

    const deleteButton = within(replyRow('Reply 1')).getByRole('button', {
      name: '删除 @user1 的回帖',
    });
    await user.click(deleteButton);
    expect(screen.getByRole('button', { name: '取消' })).toHaveFocus();
    expect(screen.queryByLabelText('删除原因（选填，只有管理员能看到）')).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(
        within(replyRow('Reply 1')).getByRole('button', { name: '删除 @user1 的回帖' }),
      ).toHaveFocus();
    });

    await user.click(
      within(replyRow('Reply 1')).getByRole('button', { name: '删除 @user1 的回帖' }),
    );
    await user.click(screen.getByRole('button', { name: '删除' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('你没有权限删除这条回帖');
    expect(
      within(replyRow('Reply 1')).getByRole('button', { name: '删除 @user1 的回帖' }),
    ).toHaveFocus();
  });

  it('navigates to the forum list with a topicDeleted notice after deleting a topic', async () => {
    rootStore.session.signIn('jwt.token', { id: 'author-1', username: 'author' });
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.click(screen.getByRole('button', { name: '删除这个话题' }));
    expect(screen.getByRole('button', { name: '取消' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: '删除' }));

    expect(await screen.findByText('forum notice: topicDeleted')).toBeInTheDocument();
    expect(topicsListInvalidate).toHaveBeenCalled();
  });

  it('shows not-found copy without retry wording when a reply hits a deleted topic', async () => {
    rootStore.locale.setLocale('zh-CN');
    rootStore.session.signIn('jwt.token', { id: 'user-current', username: 'alice' });
    createReplyMutate.mockImplementation((_input, handlers) => {
      handlers.onError?.({
        message: '话题不存在',
        data: { code: 'NOT_FOUND' },
      });
    });
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.type(screen.getByLabelText('撰写回帖'), 'reply to a deleted topic');
    await user.click(postReplyButton());

    const notice = await screen.findByText('内容不存在或已被删除');
    expect(notice).not.toHaveTextContent('重试');
    expect(notice).not.toHaveTextContent('再试');
    expect(notice.textContent ?? '').not.toMatch(/retry|try again/i);
    expect(screen.queryByText('话题不存在')).not.toBeInTheDocument();
    expect(screen.queryByText('操作没有完成，请稍后再试')).not.toBeInTheDocument();
    expect(rootStore.session.token).toBe('jwt.token');
  });

  it('invalidates both topic detail and replies list after posting a reply', async () => {
    rootStore.session.signIn('jwt.token', { id: 'user-current', username: 'alice' });
    createReplyMutate.mockImplementation((_input, handlers) =>
      handlers.onSuccess?.({
        id: 'reply-new',
        body: 'new reply',
        createdAt: '2026-05-01T00:30:00.000Z',
        author: { id: 'user-current', username: 'alice' },
        safetyStatus: 'pass',
      }),
    );
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.type(screen.getByLabelText('撰写回帖'), 'new reply');
    await user.click(postReplyButton());

    await waitFor(() => {
      expect(topicInvalidate).toHaveBeenCalledWith({ slug: 'test-topic' });
      expect(repliesInvalidate).toHaveBeenCalledWith({
        topicId: '00000000-0000-0000-0000-000000000001',
      });
    });
  });

  it('stops automatic post-create pagination after one failed fetch', async () => {
    rootStore.session.signIn('jwt.token', { id: 'user-current', username: 'alice' });
    createReplyMutate.mockImplementation((_input, handlers) =>
      handlers.onSuccess?.({
        id: 'reply-new',
        body: 'new reply',
        createdAt: '2026-05-01T00:30:00.000Z',
        author: { id: 'user-current', username: 'alice' },
        safetyStatus: 'pass',
      }),
    );
    fetchNextPage.mockImplementation(async () => {
      repliesQueryState.isFetchNextPageError = true;
      return { data: repliesQueryState.data, isError: true };
    });
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.type(screen.getByLabelText('撰写回帖'), 'new reply');
    await user.click(postReplyButton());

    await waitFor(() => {
      expect(fetchNextPage).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('回帖加载失败');
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it('shows loading instead of the end message while the first hidden reply page loads', async () => {
    const user = userEvent.setup({ delay: null });
    fetchNextPage.mockImplementation(async () => {
      repliesQueryState.isLoading = true;
      repliesQueryState.isSuccess = false;
      return new Promise(() => undefined);
    });
    renderPage();

    await user.click(loadMoreButton());

    const loadingButton = await screen.findByRole('button', { name: '加载中…' });
    expect(loadingButton).toBeDisabled();
    expect(loadingButton).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('已显示全部回帖')).not.toBeInTheDocument();
  });

  it('reuses load-more loading state while retrying failed reply pagination', async () => {
    const user = userEvent.setup({ delay: null });
    repliesQueryState.isFetchNextPageError = true;
    fetchNextPage.mockImplementation(async () => {
      repliesQueryState.isLoading = true;
      repliesQueryState.isSuccess = false;
      return new Promise(() => undefined);
    });
    renderPage();

    await user.click(screen.getByRole('button', { name: '重试' }));

    const loadingButton = await screen.findByRole('button', { name: '加载中…' });
    expect(loadingButton).toBeDisabled();
    expect(loadingButton).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('已显示全部回帖')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('visibly highlights a newly posted reply after it becomes visible', async () => {
    rootStore.session.signIn('jwt.token', { id: 'user-current', username: 'alice' });
    const newReply: ReplyFixture = {
      id: 'reply-new',
      body: 'new highlighted reply',
      createdAt: '2026-05-01T00:30:00.000Z',
      author: { id: 'user-current', username: 'alice' },
      safetyStatus: 'pass',
    };
    createReplyMutate.mockImplementation((_input, handlers) => handlers.onSuccess?.(newReply));
    repliesQueryState.hasNextPage = false;
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.type(screen.getByLabelText('撰写回帖'), 'new highlighted reply');
    topicState.data = {
      ...topicState.data!,
      replyCount: 46,
      replies: [...topicState.data!.replies, newReply],
      replyNextCursor: null,
    };
    await user.click(postReplyButton());

    const highlightedReply = await screen.findByText('new highlighted reply');
    await waitFor(() => {
      expect(highlightedReply.closest('li')).toHaveClass('border-accent-border');
      expect(highlightedReply.closest('li')).toHaveClass('bg-accent-soft');
      expect(highlightedReply.closest('li')).toHaveFocus();
    });
    const highlightedItem = highlightedReply.closest('li');
    expect(
      highlightedItem?.className.split(/\s+/).filter((name) => name.startsWith('duration-')),
    ).toEqual(['duration-0']);
    const restingItem = screen.getByText('Reply 1').closest('li');
    expect(
      restingItem?.className.split(/\s+/).filter((name) => name.startsWith('duration-')),
    ).toEqual(['duration-1000']);
  });

  it('drops a pending reply focus when the loaded row never mounts', async () => {
    const user = userEvent.setup({ delay: null });
    const view = renderPage();
    fetchNextPage.mockImplementation(async () => ({
      data: {
        pages: [{ items: [makeReply(21)], nextCursor: 'reply-21' }],
        pageParams: [topicState.data?.replyNextCursor],
      },
    }));

    await user.click(loadMoreButton());
    expect(await screen.findByText('已加载 1 条回帖')).toBeInTheDocument();
    expect(screen.queryByText('Reply 21')).not.toBeInTheDocument();

    topicState.data = {
      ...topicState.data!,
      replies: [...topicState.data!.replies, makeReply(21)],
    };
    view.rerender(
      <MemoryRouter initialEntries={['/forum/test-topic']}>
        <Routes>
          <Route path="/forum/:slug" element={<ForumDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const lateReply = await screen.findByText('Reply 21');
    expect(lateReply.closest('li')).not.toHaveFocus();
  });

  it('moves focus to the first newly loaded reply when more pages remain', async () => {
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.click(loadMoreButton());

    const firstNew = await screen.findByText('Reply 21');
    const item = firstNew.closest('li');
    expect(item).toHaveAttribute('tabindex', '-1');
    await waitFor(() => {
      expect(item).toHaveFocus();
    });
    expect(document.activeElement).not.toBe(document.body);
    expect(loadMoreButton()).toBeInTheDocument();
  });
});

describe('ForumDetailPage CH-103 topic controls', () => {
  it('does not show edited marker for a pinned topic that was never edited', () => {
    topicState.data = {
      ...topicState.data!,
      pinned: true,
      editedAt: null,
      updatedAt: '2026-05-01T00:10:00.000Z',
    };

    renderPage();

    expect(screen.getByText('置顶')).toBeInTheDocument();
    expect(screen.queryByText('已编辑')).not.toBeInTheDocument();
  });

  it('shows edited marker only when editedAt is present', () => {
    topicState.data = {
      ...topicState.data!,
      editedAt: '2026-05-01T00:02:00.000Z',
    };

    renderPage();

    expect(
      screen.getByText((_, element) => element?.textContent?.includes('已编辑') ?? false, {
        selector: 'span',
      }),
    ).toBeInTheDocument();
  });

  it('uses serverNow correction when deciding whether the edit action is visible', () => {
    rootStore.session.signIn('jwt.token', { id: 'author-1', username: 'author' });
    const localNow = Date.now();
    topicState.data = {
      ...topicState.data!,
      editableUntil: new Date(localNow + 60_000).toISOString(),
      serverNow: new Date(localNow + 120_000).toISOString(),
    };

    renderPage();

    expect(screen.queryByRole('link', { name: '编辑这个话题' })).not.toBeInTheDocument();
  });

  it('keeps focus on the pin button and announces success after pinning', async () => {
    rootStore.session.signIn('jwt.token', {
      id: 'admin-id',
      username: 'admin',
      role: 'admin',
      bannedAt: null,
    });
    rootStore.session.markSessionRefreshed();
    setPinnedMutate.mockImplementation((_input, handlers) => {
      setPinnedIsPending = true;
      void handlers.onSuccess?.({ pinned: true });
    });
    const user = userEvent.setup({ delay: null });
    const view = renderPage();

    const pinButton = screen.getByRole('button', { name: '置顶' });
    await user.click(pinButton);
    view.rerender(
      <MemoryRouter initialEntries={['/forum/test-topic']}>
        <Routes>
          <Route path="/forum/:slug" element={<ForumDetailPage />} />
          <Route path="/forum" element={<ForumLanding />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(setPinnedMutate.mock.calls[0]?.[0]).toEqual({
      id: '00000000-0000-0000-0000-000000000001',
      pinned: true,
    });
    expect(await screen.findByText('已置顶，话题会显示在列表最前')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '正在置顶…' })).toBeDisabled();

    setPinnedIsPending = false;
    view.rerender(
      <MemoryRouter initialEntries={['/forum/test-topic']}>
        <Routes>
          <Route path="/forum/:slug" element={<ForumDetailPage />} />
          <Route path="/forum" element={<ForumLanding />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole('button', { name: '置顶' })).toHaveFocus();
    expect(topicsListInvalidate).toHaveBeenCalled();
  });

  it('tabs the admin reply reason before delete and cancel, and keeps it after Esc clears it', async () => {
    rootStore.session.signIn('jwt.token', {
      id: 'admin-1',
      username: 'admin',
      role: 'admin',
      bannedAt: null,
    });
    rootStore.session.markSessionRefreshed();
    deleteReplyMutate.mockImplementation((input, handlers) => {
      handlers.onError?.({ data: { code: 'INTERNAL_SERVER_ERROR' } }, input);
    });
    const user = userEvent.setup({ delay: null });
    renderPage();

    const trigger = within(replyRow('Reply 1')).getByRole('button', { name: '删除 @user1 的回帖' });
    await user.click(trigger);
    const reason = screen.getByLabelText('删除原因（选填，只有管理员能看到）');
    const remove = screen.getByRole('button', { name: '删除' });
    const cancel = screen.getByRole('button', { name: '取消' });
    expect(cancel).toHaveFocus();
    reason.focus();
    await user.tab();
    expect(remove).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();

    await user.type(reason, ' off topic ');
    await user.click(remove);
    expect(deleteReplyMutate).toHaveBeenCalledWith(
      { id: 'reply-01', reason: 'off topic' },
      expect.objectContaining({ onError: expect.any(Function) }),
    );
    expect(reason).toHaveValue(' off topic ');
    expect(screen.getByRole('alert')).toHaveTextContent('删除失败，请重试');

    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(
        within(replyRow('Reply 1')).getByRole('button', { name: '删除 @user1 的回帖' }),
      ).toHaveFocus(),
    );
    expect(screen.queryByLabelText('删除原因（选填，只有管理员能看到）')).not.toBeInTheDocument();
  });

  it('hides reply, edit, and report when the viewer is banned', () => {
    rootStore.session.signIn('jwt.token', {
      id: 'author-1',
      username: 'author',
      bannedAt: '2026-10-27T00:00:00.000Z',
    });
    renderPage();
    expect(screen.getByText('你的账号已被封禁，不能回帖。')).not.toHaveAttribute('role', 'alert');
    expect(screen.queryByRole('button', { name: '发布回帖' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /编辑/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '举报' })).not.toBeInTheDocument();
  });

  it('keeps the reply draft when the write returns USER_BANNED', async () => {
    const user = userEvent.setup({ delay: null });
    rootStore.session.signIn('jwt.token', { id: 'user-current', username: 'alice' });
    createReplyMutate.mockImplementation((_input, handlers) => {
      handlers.onError?.({
        message: 'Prisma LEAK',
        data: { code: 'FORBIDDEN', appCode: 'USER_BANNED' },
      });
    });
    renderPage();
    const field = screen.getByLabelText('撰写回帖');
    await user.type(field, 'keep the reply');
    await user.click(postReplyButton());
    expect(screen.getByRole('alert')).toHaveTextContent('你的账号已被封禁，这次操作没有完成。');
    expect(screen.getByRole('alert')).not.toHaveTextContent('Prisma');
    expect(field).toHaveValue('keep the reply');
  });
});

describe('ForumDetailPage CH-221 topic h1', () => {
  it('renders the topic title as the only h1 and keeps the replies h2 (21-2/21-3)', () => {
    renderPage();
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveAccessibleName('Test topic');
    expect(h1s[0]).toHaveAttribute('tabindex', '-1');
    expect(h1s[0]).toHaveClass(
      'font-semibold',
      'tracking-tight',
      'min-w-0',
      'wrap-anywhere',
      'text-2xl',
    );
    // CH-221 v1.3: ef69d16's merged CardTitle has no leading-none (text-2xl wins the line height).
    expect(h1s[0]).not.toHaveClass('leading-none');
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelector('h1')?.textContent).toBe('Test topic');
    expect(screen.getByRole('heading', { level: 2, name: '回帖（45）' })).toBeInTheDocument();
  });

  it('demotes a source "# x" in the topic body and replies to h2 (21-6)', () => {
    const reply = { ...makeReply(1), body: '# x' };
    availableReplies = [reply];
    topicState.data = {
      ...topicState.data!,
      body: '# x',
      replies: [reply],
      replyCount: 1,
      replyNextCursor: null,
    };
    renderPage();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelector('h1')?.textContent).toBe('Test topic');
    expect(screen.getAllByRole('heading', { level: 2, name: 'x' })).toHaveLength(2);
  });

  it('moves focus to the h1 when the edit link disappears at the deadline (21-2)', async () => {
    // Fake clock: the deadline is reached by advancing time, not by waiting on the real clock.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    try {
      const now = new Date('2026-11-03T04:00:00.000Z').getTime();
      vi.setSystemTime(now);
      rootStore.session.signIn('jwt.token', { id: 'author-1', username: 'author' });
      topicState.data = {
        ...topicState.data!,
        editableUntil: new Date(now + 400).toISOString(),
        serverNow: new Date(now).toISOString(),
      };
      renderPage();
      const edit = screen.getByRole('link', { name: '编辑这个话题' });
      edit.focus();
      expect(edit).toHaveFocus();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(screen.queryByRole('link', { name: '编辑这个话题' })).toBeNull();
      expect(screen.getByRole('heading', { level: 1, name: 'Test topic' })).toHaveFocus();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps focus on the edited notice after a successful edit (21-2)', async () => {
    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/forum/test-topic', state: { notice: 'topicEdited' } }]}
      >
        <Routes>
          <Route path="/forum/:slug" element={<ForumDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('status'));
    expect(screen.getByRole('heading', { level: 1, name: 'Test topic' })).not.toHaveFocus();
  });
});

describe('ForumDetailPage CH-223 images', () => {
  it('applies the https image rule to the topic body and to replies (23-1, 23-2)', () => {
    const reply = { ...replies[0]!, body: SAMPLE_F };
    availableReplies = [reply, ...replies.slice(1)];
    topicState.data = {
      ...topicState.data!,
      body: SAMPLE_F,
      replies: [reply, ...replies.slice(1, 20)],
    };

    renderPage();

    const roots = sampleFRoots();
    expect(roots).toHaveLength(2);
    for (const root of roots) expectSampleFDom(root);
    expect(roots[1]!.closest('li, article')).not.toBeNull();
  });
});

describe('ForumDetailPage author safety status (CH-253)', () => {
  const blockedTitle = '内容未通过审核，没有发布。';

  function makeBlocked() {
    if (!topicState.data) throw new Error('fixture missing');
    // Title and body would never arrive for a blocked topic; a non-empty
    // value proves the page does not read them.
    topicState.data = {
      ...topicState.data,
      safetyStatus: 'blocked',
      title: 'LEAK-TITLE',
      body: 'LEAK-BODY',
      replies: [],
      replyCount: 0,
      replyNextCursor: null,
    };
  }

  it('renders the blocked notice for the author instead of the topic (253-1, 253-2)', () => {
    rootStore.locale.setLocale('zh-CN');
    rootStore.session.signIn('jwt.token', { id: 'author-1', username: 'author' });
    makeBlocked();
    renderPage('/forum/test-topic#reply-2a9b89a4-c6f5-4a1c-9e1f-12bb89a4c6f5');

    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent(blockedTitle);
    expect(headings[0]?.closest('[role="alert"]')).not.toBeNull();
    const crumbs = within(screen.getByRole('navigation', { name: '面包屑导航' })).getAllByRole(
      'listitem',
    );
    expect(crumbs.map((item) => item.textContent?.replace('/', '').trim())).toEqual([
      '首页',
      '社区论坛',
      '未发布的话题',
    ]);
    expect(screen.getByText('未发布的话题')).toHaveAttribute('aria-current', 'page');
    expect(
      screen.getByText('只有你能看到这条提示。删除这个话题，或者改写后发布新话题。'),
    ).toHaveClass('text-muted');
    expect(screen.getByRole('link', { name: '发布新话题' })).toHaveAttribute('href', '/forum/new');
    expect(document.title).toBe('未发布的话题 · Cardhub');
    expect(document.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex');

    const text = document.body.textContent ?? '';
    expect(text).not.toContain('LEAK-TITLE');
    expect(text).not.toContain('LEAK-BODY');
    expect(screen.queryByLabelText('撰写回帖')).not.toBeInTheDocument();
    // CH-266 §3-3 adds the author's own 删除 button to the blocked notice.
    expect(screen.queryByRole('button', { name: /举报|置顶/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '删除' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /编辑/ })).not.toBeInTheDocument();
    expect(screen.queryByText('没能直接跳到这条回复，它在下面的评论里。')).not.toBeInTheDocument();
  });

  it('uses the English copy', () => {
    rootStore.locale.setLocale('en-US');
    rootStore.session.signIn('jwt.token', { id: 'author-1', username: 'author' });
    makeBlocked();
    renderPage();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      "This didn't pass review and wasn't published.",
    );
    expect(screen.getByRole('link', { name: 'New topic' })).toBeInTheDocument();
    expect(document.title).toBe('Unpublished topic · Cardhub');
    rootStore.locale.setLocale('zh-CN');
  });

  it('drops the new-topic button for a banned author (253-2)', () => {
    rootStore.locale.setLocale('zh-CN');
    rootStore.session.signIn('jwt.token', {
      id: 'author-1',
      username: 'author',
      bannedAt: '2026-12-01T00:00:00.000Z',
    });
    makeBlocked();
    renderPage();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(blockedTitle);
    expect(screen.queryByRole('link', { name: '发布新话题' })).not.toBeInTheDocument();
  });

  it('keeps the normal page and no tag for a pass topic', () => {
    rootStore.locale.setLocale('zh-CN');
    renderPage();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Test topic');
    expect(screen.queryByText(blockedTitle)).not.toBeInTheDocument();
    expect(screen.queryByText('审核中')).not.toBeInTheDocument();
  });

  it('keeps the not-found state when the API answers NOT_FOUND (253-3)', () => {
    rootStore.locale.setLocale('zh-CN');
    topicState.isError = true;
    topicState.error = { message: '话题不存在', data: { code: 'NOT_FOUND' } };
    topicState.data = undefined;
    renderPage();

    expect(screen.getByText('内容不存在')).toBeInTheDocument();
    expect(screen.queryByText(blockedTitle)).not.toBeInTheDocument();

    // CH-266 §12 v1.1: the not-found text is the page's only h1.
    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('内容不存在');
    expect(headings[0]).toHaveClass('border-dashed');
  });

  it('tags an author review topic next to the only h1 (253-11, 253-12)', () => {
    rootStore.locale.setLocale('zh-CN');
    rootStore.session.signIn('jwt.token', { id: 'author-1', username: 'author' });
    if (!topicState.data) throw new Error('fixture missing');
    topicState.data = { ...topicState.data, safetyStatus: 'review' };
    renderPage();

    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]?.textContent).toBe('Test topic');
    const tag = screen.getByText('审核中');
    expect(headings[0]?.contains(tag)).toBe(false);
    expect(tag.parentElement).toBe(headings[0]?.parentElement);
  });

  it('shows the new blocked copy when a reply is blocked and keeps the text (253-15)', async () => {
    rootStore.locale.setLocale('zh-CN');
    rootStore.session.signIn('jwt.token', { id: 'user-current', username: 'alice' });
    createReplyMutate.mockImplementation((_input, handlers) => {
      handlers.onError?.({
        message: '内容未通过审核，请修改后再试',
        data: { code: 'BAD_REQUEST', appCode: 'CONTENT_BLOCKED' },
      });
    });
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.type(screen.getByLabelText('撰写回帖'), 'blocked reply text');
    await user.click(postReplyButton());

    const alert = await screen.findByText('内容未通过审核，没有发布。修改内容后可以重新提交。');
    expect(alert.closest('[role="alert"]')).not.toBeNull();
    expect(screen.queryByText(/请修改后再试/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('撰写回帖')).toHaveValue('blocked reply text');
  });
});

// Backlog item 38: moderation controls follow CH-218 §9 (isActiveAdmin, and only
// after auth.me returned for this page load).
describe('ForumDetailPage admin moderation by active admin (item 38)', () => {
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
    it(`${name}: pin is ${shown ? 'shown' : 'hidden'}`, () => {
      rootStore.session.signIn('jwt.token', user);
      if (refreshed) rootStore.session.markSessionRefreshed();
      renderPage();
      const pin = screen.queryByRole('button', { name: '置顶' });
      if (shown) expect(pin).toBeInTheDocument();
      else expect(pin).not.toBeInTheDocument();
    });
  }
});

describe('ForumDetailPage author blocked state (CH-266)', () => {
  const topicId = '00000000-0000-0000-0000-000000000001';
  const blockedReplyId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  function makeBlockedTopic(blockedReason?: 'text' | 'image' | 'text_and_image' | null) {
    if (!topicState.data) throw new Error('fixture missing');
    topicState.data = {
      ...topicState.data,
      safetyStatus: 'blocked',
      title: 'LEAK-TITLE',
      body: 'LEAK-BODY',
      replies: [],
      replyCount: 0,
      replyNextCursor: null,
      ...(blockedReason === undefined ? {} : { blockedReason }),
    };
    rootStore.session.signIn('jwt.token', { id: 'author-1', username: 'author' });
  }

  function withOwnBlockedReply(blockedReason: 'text' | 'image' | 'text_and_image' | null) {
    const blocked: ReplyFixture = {
      id: blockedReplyId,
      body: '',
      createdAt: '2026-05-01T00:02:30.000Z',
      author: { id: 'author-1', username: 'author' },
      safetyStatus: 'blocked',
      blockedReason,
    };
    if (!topicState.data) throw new Error('fixture missing');
    const list = [...replies.slice(0, 2), blocked, ...replies.slice(2, 19)];
    topicState.data = { ...topicState.data, replies: list, replyNextCursor: null };
    availableReplies = list;
    rootStore.session.signIn('jwt.token', { id: 'author-1', username: 'author' });
  }

  it.each([
    ['text', '原因：文字内容未通过审核。'],
    ['image', '原因：图片未通过审核。'],
    ['text_and_image', '原因：文字内容和图片未通过审核。'],
  ] as const)(
    'shows the %s reason line between the heading and the hint (§3-2)',
    (reason, text) => {
      rootStore.locale.setLocale('zh-CN');
      makeBlockedTopic(reason);
      renderPage();
      const line = screen.getByText(text);
      expect(line.tagName).toBe('P');
      expect(line).toHaveClass('text-sm', 'text-muted', 'wrap-anywhere');
      const heading = screen.getByRole('heading', { level: 1 });
      const hint = screen.getByText('只有你能看到这条提示。删除这个话题，或者改写后发布新话题。');
      expect(heading.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(line.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    },
  );

  it.each([null, undefined] as const)(
    'omits the reason line when blockedReason is %s (§3-2)',
    (reason) => {
      rootStore.locale.setLocale('zh-CN');
      makeBlockedTopic(reason);
      renderPage();
      expect(screen.queryByText(/^原因：/)).not.toBeInTheDocument();
    },
  );

  it('uses the English reason copy', () => {
    rootStore.locale.setLocale('en-US');
    makeBlockedTopic('text_and_image');
    renderPage();
    expect(
      screen.getByText("Reason: the text and an image didn't pass review."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Only you can see this. Delete this topic, or rewrite it and post a new topic.',
      ),
    ).toBeInTheDocument();
    rootStore.locale.setLocale('zh-CN');
  });

  it('puts 删除 before 发布新话题 in one action row, and only 删除 when banned (§3-3)', () => {
    rootStore.locale.setLocale('zh-CN');
    makeBlockedTopic('text');
    const { unmount } = renderPage();
    const del = screen.getByRole('button', { name: '删除' });
    const link = screen.getByRole('link', { name: '发布新话题' });
    expect(del.parentElement).toBe(link.parentElement);
    expect(del.parentElement).toHaveClass('flex', 'flex-wrap', 'items-center', 'gap-3');
    expect(del.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(del).toHaveClass('min-h-6', 'border-danger-border', 'text-danger');
    unmount();

    rootStore.session.signIn('jwt.token', {
      id: 'author-1',
      username: 'author',
      bannedAt: '2026-12-01T00:00:00.000Z',
    });
    renderPage();
    expect(screen.getByRole('button', { name: '删除' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '发布新话题' })).not.toBeInTheDocument();
  });

  it('confirms in place, focuses 取消, Esc cancels and returns focus to 删除 (§3-4, §9)', async () => {
    rootStore.locale.setLocale('zh-CN');
    makeBlockedTopic('text');
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: '删除' }));
    const group = screen.getByRole('group', { name: '确认删除该话题？此操作不可撤销。' });
    expect(within(group).getByRole('button', { name: '取消' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('group', { name: '确认删除该话题？此操作不可撤销。' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '删除' })).toHaveFocus();
    expect(deleteTopicMutate).not.toHaveBeenCalled();
  });

  it('deletes the topic and lands on /forum with the deleted notice (§3-4)', async () => {
    rootStore.locale.setLocale('zh-CN');
    makeBlockedTopic('text');
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: '删除' }));
    const group = screen.getByRole('group', { name: '确认删除该话题？此操作不可撤销。' });
    await user.click(within(group).getByRole('button', { name: '删除' }));
    expect(deleteTopicMutate).toHaveBeenCalledWith({ id: topicId }, expect.anything());
    expect(await screen.findByText('forum notice: topicDeleted')).toBeInTheDocument();
  });

  it('treats NOT_FOUND on delete as deleted (§3-4)', async () => {
    rootStore.locale.setLocale('zh-CN');
    makeBlockedTopic('text');
    deleteTopicMutate.mockImplementation((_input, handlers) =>
      handlers.onError?.({ data: { code: 'NOT_FOUND' } }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: '删除' }));
    await user.click(
      within(screen.getByRole('group', { name: '确认删除该话题？此操作不可撤销。' })).getByRole(
        'button',
        { name: '删除' },
      ),
    );
    expect(await screen.findByText('forum notice: topicDeleted')).toBeInTheDocument();
  });

  it('shows a role=alert error under the confirm group when delete fails (§3-4)', async () => {
    rootStore.locale.setLocale('zh-CN');
    makeBlockedTopic('text');
    deleteTopicMutate.mockImplementation((_input, handlers) =>
      handlers.onError?.({ data: { code: 'INTERNAL_SERVER_ERROR' } }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: '删除' }));
    await user.click(
      within(screen.getByRole('group', { name: '确认删除该话题？此操作不可撤销。' })).getByRole(
        'button',
        { name: '删除' },
      ),
    );
    const alert = await screen.findByRole('alert', { name: '' }).catch(() => null);
    const error = screen.getByText('删除失败，请重试');
    expect(alert ?? error).toHaveAttribute('role', 'alert');
    const group = screen.getByRole('group', { name: '确认删除该话题？此操作不可撤销。' });
    expect(group.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders the author own blocked reply as a placeholder in its original row (§4)', () => {
    rootStore.locale.setLocale('zh-CN');
    withOwnBlockedReply('image');
    renderPage();
    const row = document.getElementById('reply-' + blockedReplyId);
    if (!row) throw new Error('placeholder missing');
    expect(row.tagName).toBe('LI');
    expect(row).toHaveAttribute('tabindex', '-1');
    expect(row).toHaveClass('scroll-mt-20');
    const status = within(row).getByText('这条回帖未通过审核，没有发布。');
    expect(status).toHaveClass('text-sm', 'text-danger', 'wrap-anywhere');
    expect(within(row).getByText('原因：图片未通过审核。')).toHaveClass('mt-1', 'text-muted');
    expect(within(row).getByText('只有你能看到。')).toHaveClass('mt-1', 'text-muted');
    expect(within(row).getByText('@author')).toBeInTheDocument();
    const del = within(row).getByRole('button', { name: '删除这条未发布的回帖' });
    expect(del).toHaveTextContent('删除');
    expect(within(row).queryByRole('button', { name: /举报/ })).not.toBeInTheDocument();
    expect(row.querySelector('[role="alert"], [role="status"]')).toBeNull();
    const rows = screen.getAllByRole('listitem').filter((item) => item.id.startsWith('reply-'));
    expect(rows.indexOf(row)).toBe(2);
  });

  it('omits the reply reason line when it is null (§4-3)', () => {
    rootStore.locale.setLocale('zh-CN');
    withOwnBlockedReply(null);
    renderPage();
    const row = document.getElementById('reply-' + blockedReplyId);
    if (!row) throw new Error('placeholder missing');
    expect(within(row).queryByText(/^原因：/)).not.toBeInTheDocument();
    expect(within(row).getByText('只有你能看到。')).toBeInTheDocument();
  });

  it('deletes the placeholder through the reply delete flow (§4-4)', async () => {
    rootStore.locale.setLocale('zh-CN');
    withOwnBlockedReply('image');
    const user = userEvent.setup();
    renderPage();
    const row = document.getElementById('reply-' + blockedReplyId);
    if (!row) throw new Error('placeholder missing');
    await user.click(within(row).getByRole('button', { name: '删除这条未发布的回帖' }));
    const group = within(row).getByRole('group', { name: '确认删除该回帖？此操作不可撤销。' });
    await user.click(within(group).getByRole('button', { name: '删除' }));
    expect(deleteReplyMutate).toHaveBeenCalledWith({ id: blockedReplyId }, expect.anything());
    await waitFor(() => expect(document.getElementById('reply-' + blockedReplyId)).toBeNull());
  });

  it('scrolls to and focuses the placeholder for #reply-<id> without the missing hint (§4-6)', async () => {
    rootStore.locale.setLocale('zh-CN');
    withOwnBlockedReply('image');
    renderPage('/forum/test-topic#reply-' + blockedReplyId);
    await waitFor(() => expect(document.getElementById('reply-' + blockedReplyId)).toHaveFocus());
    expect(screen.queryByText('这条回复可能已被删除或折叠。')).not.toBeInTheDocument();
  });
});
