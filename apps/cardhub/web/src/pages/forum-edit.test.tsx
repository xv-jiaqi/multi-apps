import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { SAMPLE_F, expectSampleFDom, sampleFRoots } from '../../test/ch223-sample';
import { rootStore } from '../stores/root-store';

const updateMutate = vi.fn();
const topicInvalidate = vi.fn();
const topicsListInvalidate = vi.fn();

type TopicFixture = {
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
  replies: [];
  replyNextCursor: null;
  safetyStatus?: 'pass' | 'review' | 'unchecked' | 'blocked';
};

const topicState: {
  isLoading: boolean;
  isError: boolean;
  error: { data?: { code?: string } } | null;
  data: TopicFixture | undefined;
  refetch: () => void;
} = {
  isLoading: false,
  isError: false,
  error: null,
  data: undefined,
  refetch: vi.fn(),
};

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
          useMutation: () => ({ mutate: vi.fn(), isPending: false }),
        },
        update: {
          useMutation: ({
            onSuccess,
            onError,
          }: {
            onSuccess?: () => void | Promise<void>;
            onError?: (error: { data?: { code?: string; appCode?: string } }) => void;
          }) => ({
            mutate: (input: unknown) => updateMutate(input, { onSuccess, onError }),
            isPending: false,
          }),
        },
        list: {
          invalidate: vi.fn(),
        },
      },
    },
    useUtils: () => ({
      forum: {
        topics: {
          bySlug: { invalidate: topicInvalidate },
          list: { invalidate: topicsListInvalidate },
        },
      },
    }),
  },
}));

import { ForumEditPage } from './forum-edit';

function LoginProbe() {
  const location = useLocation();
  return <p>login:{String((location.state as { from?: string } | null)?.from)}</p>;
}

function makeTopic(overrides: Partial<TopicFixture> = {}): TopicFixture {
  return {
    id: overrides.id ?? '11111111-1111-4111-a111-111111111111',
    slug: overrides.slug ?? 'test-topic',
    title: overrides.title ?? 'Original title',
    body: overrides.body ?? 'Original body',
    pinned: overrides.pinned ?? false,
    editedAt: overrides.editedAt ?? null,
    createdAt: overrides.createdAt ?? new Date().toISOString(),
    updatedAt: overrides.updatedAt ?? new Date().toISOString(),
    editableUntil: overrides.editableUntil ?? new Date(Date.now() + 5 * 60_000).toISOString(),
    serverNow: overrides.serverNow ?? new Date().toISOString(),
    author: overrides.author ?? { id: 'author-1', username: 'author' },
    replyCount: overrides.replyCount ?? 0,
    replies: [],
    replyNextCursor: null,
    safetyStatus: overrides.safetyStatus,
  };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/forum/test-topic/edit']}>
      <Routes>
        <Route path="/forum/:slug/edit" element={<ForumEditPage />} />
        <Route path="/login" element={<LoginProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  rootStore.locale.setLocale('zh-CN');
  rootStore.session.signIn('jwt.token', { id: 'author-1', username: 'author' });
  topicState.isLoading = false;
  topicState.isError = false;
  topicState.error = null;
  topicState.data = makeTopic();
  updateMutate.mockReset();
  topicInvalidate.mockReset();
  topicsListInvalidate.mockReset();
});

describe('ForumEditPage', () => {
  it('disables save and shows the amber alert as soon as editableUntil is reached', async () => {
    vi.useFakeTimers();
    try {
      const now = new Date('2026-10-18T00:00:00.000Z');
      vi.setSystemTime(now);
      topicState.data = makeTopic({
        editableUntil: new Date(now.getTime() + 45_000).toISOString(),
        serverNow: now.toISOString(),
      });
      renderPage();

      fireEvent.change(screen.getByLabelText('正文'), { target: { value: 'Changed body' } });
      expect(screen.getByRole('button', { name: '保存修改' })).toBeEnabled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(document.querySelector('p[aria-live="off"]')).toHaveTextContent('还可编辑不到 1 分钟');

      await act(async () => {
        vi.advanceTimersByTime(45_000);
      });

      const subtitle = document.querySelector('p[aria-live="off"]');
      expect(screen.getByRole('button', { name: '保存修改' })).toBeDisabled();
      expect(screen.getByRole('alert')).toHaveTextContent('已超过 5 分钟编辑时限');
      expect(subtitle).toHaveTextContent('已超过 5 分钟编辑时限');
      expect(subtitle).not.toHaveTextContent('还可编辑不到 1 分钟');
    } finally {
      vi.useRealTimers();
    }
  });

  it('disables save when title and body are unchanged', () => {
    renderPage();

    expect(screen.getByRole('button', { name: '保存修改' })).toBeDisabled();
    expect(document.title).toBe('编辑话题 · Cardhub');
  });

  it('uses the English document title', () => {
    rootStore.locale.setLocale('en-US');
    renderPage();
    expect(document.title).toBe('Edit topic · Cardhub');
  });

  it('keeps the edited body and shows amber alert when the server returns FORBIDDEN', async () => {
    updateMutate.mockImplementation((_input, handlers) => {
      handlers.onError?.({ data: { code: 'FORBIDDEN' } });
    });
    const user = userEvent.setup();
    renderPage();

    const body = screen.getByLabelText('正文');
    await user.clear(body);
    await user.type(body, 'Draft that should remain');
    await user.click(screen.getByRole('button', { name: '保存修改' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('已超过 5 分钟编辑时限');
    expect(screen.getByDisplayValue('Draft that should remain')).toBeInTheDocument();
  });

  it('shows not-allowed state for non-owners', () => {
    rootStore.session.signIn('jwt.token', { id: 'someone-else', username: 'bob' });

    renderPage();

    expect(screen.getByText('这个话题已不能编辑')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '返回话题' })).toBeInTheDocument();
  });

  it('shows the ban notice instead of the editor', () => {
    rootStore.session.signIn('jwt.token', {
      id: 'author-1',
      username: 'author',
      bannedAt: '2026-10-27T00:00:00.000Z',
    });
    renderPage();
    expect(screen.getByText('你的账号已被封禁，不能编辑话题。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存修改' })).not.toBeInTheDocument();
  });

  it('redirects anonymous users to login with from state', async () => {
    rootStore.session.signOut();

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('login:/forum/test-topic/edit')).toBeInTheDocument();
    });
  });
});

describe('ForumEditPage CH-221 §5 h1 (21-11)', () => {
  it('renders the page title as the only h1 with the f80efda classes', () => {
    renderPage();
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveTextContent('编辑话题');
    expect(h1s[0]!.tagName).toBe('H1');
    expect(h1s[0]!.className).toBe('font-semibold tracking-tight text-2xl');
    expect(h1s[0]).not.toHaveAttribute('tabindex');
    expect(document.querySelectorAll('h1')).toHaveLength(1);
  });

  it('uses the English title in en-US', () => {
    rootStore.locale.setLocale('en-US');
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Edit topic');
  });

  it('keeps one h1 when the preview shows "# x\\n## y" as two h2', async () => {
    const user = userEvent.setup();
    renderPage();
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '# x\n## y' } });
    await user.click(screen.getByRole('button', { name: '预览' }));
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 2, name: 'x' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'y' })).toBeInTheDocument();
  });

  it('has no h1 when the account is banned (5-5)', () => {
    rootStore.session.signIn('jwt.token', {
      id: 'author-1',
      username: 'author',
      bannedAt: '2026-10-27T00:00:00.000Z',
    });
    renderPage();
    expect(document.querySelectorAll('h1')).toHaveLength(0);
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
  });
});

describe('ForumEditPage CH-223 preview images', () => {
  it('previews sample F with the https rule and saves the body unchanged (23-1, 23-9)', async () => {
    const user = userEvent.setup();
    renderPage();
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: SAMPLE_F } });
    await user.click(screen.getByRole('button', { name: '预览' }));

    const roots = sampleFRoots();
    expect(roots).toHaveLength(1);
    expectSampleFDom(roots[0]!);

    const save = screen.getByRole('button', { name: '保存修改' });
    expect(save).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(save);
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate.mock.calls[0]![0]).toMatchObject({ body: SAMPLE_F });
  });
});

describe('ForumEditPage author safety status (CH-253)', () => {
  it('shows the blocked notice with no form for the author (253-4)', () => {
    topicState.data = makeTopic({
      safetyStatus: 'blocked',
      title: 'LEAK-TITLE',
      body: 'LEAK-BODY',
    });
    renderPage();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      '内容未通过审核，没有发布。',
    );
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存修改' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '发布新话题' })).toHaveAttribute('href', '/forum/new');
    expect(screen.getByText('未发布的话题')).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByText('编辑')).not.toBeInTheDocument();
    expect(document.title).toBe('未发布的话题 · Cardhub');
    expect(document.body.textContent).not.toContain('LEAK-TITLE');
  });

  it('says the text was blocked, not "save failed", on CONTENT_BLOCKED (253-15)', async () => {
    updateMutate.mockImplementation((_input, handlers) => {
      handlers.onError?.({ data: { code: 'BAD_REQUEST', appCode: 'CONTENT_BLOCKED' } });
    });
    const user = userEvent.setup();
    renderPage();

    const body = screen.getByLabelText('正文');
    await user.clear(body);
    await user.type(body, 'Rewritten body');
    await user.click(screen.getByRole('button', { name: '保存修改' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '内容未通过审核，没有发布。修改内容后可以重新提交。',
    );
    expect(screen.queryByText('保存失败，请重试')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Rewritten body')).toBeInTheDocument();
  });

  it('still says "save failed" for other errors', async () => {
    updateMutate.mockImplementation((_input, handlers) => {
      handlers.onError?.({ data: { code: 'INTERNAL_SERVER_ERROR' } });
    });
    const user = userEvent.setup();
    renderPage();

    const body = screen.getByLabelText('正文');
    await user.clear(body);
    await user.type(body, 'Another body');
    await user.click(screen.getByRole('button', { name: '保存修改' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败，请重试');
  });
});
