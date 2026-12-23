import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { rootStore } from '../../stores/root-store';
import { AdminNewsPage } from './news';
import { NewArticlePage } from './news-form-page';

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

type Row = Record<string, unknown> & { id: string; slug: string; title: string; status: string };

const harness = vi.hoisted(() => ({
  rows: [] as Row[],
  cats: [] as Array<Record<string, unknown>>,
  listInputs: [] as unknown[],
  update: vi.fn(),
  remove: vi.fn(),
  create: vi.fn(),
  catCreate: vi.fn(),
  catUpdate: vi.fn(),
  catRemove: vi.fn(),
}));

function trpcError(code: string, adminCode?: string, zod?: Record<string, string[]>) {
  return Object.assign(new Error('QA-INJECTED-admin'), {
    data: {
      code,
      ...(adminCode ? { adminCatalogError: { code: adminCode } } : {}),
      ...(zod ? { zodError: { fieldErrors: zod } } : {}),
    },
  });
}

vi.mock('../../lib/trpc', () => {
  const ready = (data: unknown) => ({
    data,
    isLoading: false,
    isPending: false,
    isFetching: false,
    isError: false,
    isSuccess: true,
    error: null,
    errorUpdateCount: 0,
    dataUpdatedAt: 1,
    refetch: vi.fn(),
  });
  const mutation = (fn: () => (input: unknown) => Promise<unknown>) => ({
    useMutation: () => ({ mutateAsync: (input: unknown) => fn()(input), isPending: false }),
  });
  const invalidate = { invalidate: vi.fn(async () => undefined) };
  return {
    clearActiveQueryClient: vi.fn(),
    trpc: {
      useUtils: () => ({
        news: { ...invalidate, categories: { list: invalidate } },
        admin: { news: { list: invalidate }, newsCategories: { list: invalidate } },
      }),
      search: {
        global: {
          useQuery: () => ({
            data: undefined,
            isFetching: false,
            isError: false,
            isSuccess: false,
          }),
        },
      },
      news: {
        categories: { list: { useQuery: () => ready(harness.cats) } },
        bySlug: { useQuery: () => ready(undefined) },
      },
      admin: {
        news: {
          list: {
            useInfiniteQuery: (input: unknown) => {
              harness.listInputs.push(input);
              return {
                ...ready({ pages: [{ items: harness.rows, nextCursor: null }] }),
                hasNextPage: false,
                isFetchingNextPage: false,
                isFetchNextPageError: false,
                fetchNextPage: vi.fn(),
              };
            },
          },
          update: mutation(() => harness.update),
          delete: mutation(() => harness.remove),
          create: mutation(() => harness.create),
        },
        newsCategories: {
          list: { useQuery: () => ready(harness.cats) },
          create: mutation(() => harness.catCreate),
          update: mutation(() => harness.catUpdate),
          delete: mutation(() => harness.catRemove),
        },
      },
    },
  };
});

function row(index: number, partial: Partial<Row> = {}): Row {
  return {
    id: 'id-' + index,
    slug: 'post-' + index,
    title: '标题' + index,
    summary: '摘要',
    coverUrl: null,
    status: 'DRAFT',
    publishedAt: null,
    sourceUrl: null,
    createdAt: '2026-12-16T18:00:00.000Z',
    updatedAt: '2026-12-16T18:00:00.000Z',
    category: null,
    ...partial,
  };
}

function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/admin/news', element: <AdminNewsPage /> },
      { path: '/admin/news/new', element: <NewArticlePage /> },
    ],
    { initialEntries: [path] },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}

beforeEach(() => {
  rootStore.locale.setLocale('zh-CN');
  rootStore.session.signIn('token', {
    id: 'admin',
    username: 'admin',
    role: 'admin',
    bannedAt: null,
  });
  harness.rows = [
    row(1),
    row(2, { status: 'PUBLISHED', publishedAt: '2026-12-16T18:00:00.000Z' }),
    row(3),
  ];
  harness.cats = [
    { id: 'c1', slug: 'tour', name: '赛事', sortOrder: 0, articleCount: 2 },
    { id: 'c2', slug: 'shop', name: '店铺', sortOrder: 1, articleCount: 0 },
  ];
  harness.listInputs.length = 0;
  for (const fn of [
    harness.update,
    harness.remove,
    harness.create,
    harness.catCreate,
    harness.catUpdate,
    harness.catRemove,
  ]) {
    fn.mockReset();
  }
});

describe('/admin/news (CH-214 §6)', () => {
  it('214-8: tells a non-admin that only admins manage content', () => {
    rootStore.session.signIn('token', { id: 'u', username: 'u', role: 'user' });
    renderAt('/admin/news');
    expect(screen.getByText('仅管理员可以管理内容')).toBeInTheDocument();
  });

  it('214-9: lists drafts with status text, and filters by status from the keyboard', async () => {
    const user = userEvent.setup();
    renderAt('/admin/news');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 2, name: '文章' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '栏目' })).toBeInTheDocument();
    const table = screen.getAllByRole('table')[0] as HTMLElement;
    expect(within(table).getAllByText('草稿')).toHaveLength(2);
    expect(within(table).getByText('已发布')).toBeInTheDocument();
    expect(within(table).getByRole('link', { name: '标题1' })).toHaveAttribute(
      'href',
      '/admin/news/post-1/edit',
    );
    const preview = within(table).getAllByRole('link', { name: /预览/ })[0];
    expect(preview).toHaveAttribute('href', '/news/post-1');
    expect(preview).toHaveAttribute('target', '_blank');
    expect(harness.listInputs.at(-1)).toEqual({ limit: 50 });

    const group = screen.getByRole('group', { name: '状态' });
    const all = within(group).getByRole('radio', { name: '全部' });
    all.focus();
    await user.keyboard('{ArrowRight}');
    await waitFor(() =>
      expect(harness.listInputs.at(-1)).toEqual({ limit: 50, status: 'PUBLISHED' }),
    );
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(harness.listInputs.at(-1)).toEqual({ limit: 50, status: 'DRAFT' }));
  });

  it('CH-214 §6-3 v3: leaves 发布日期 blank with sr-only 未发布 for drafts, even drafts that were published before', () => {
    harness.rows = [
      row(1),
      row(2, { status: 'PUBLISHED', publishedAt: '2026-12-16T18:00:00.000Z' }),
      row(3, { status: 'DRAFT', publishedAt: '2026-12-15T18:00:00.000Z' }),
    ];
    renderAt('/admin/news');
    const table = screen.getAllByRole('table')[0] as HTMLElement;
    const cellOf = (title: string) => {
      const tr = within(table).getByRole('link', { name: title }).closest('tr') as HTMLElement;
      return tr.querySelectorAll('td')[3] as HTMLElement;
    };
    const published = cellOf('标题2');
    expect(published.querySelector('time')).toHaveAttribute('datetime', '2026-12-16T18:00:00.000Z');
    expect(published).toHaveTextContent('2026年12月17日');
    for (const title of ['标题1', '标题3']) {
      const cell = cellOf(title);
      expect(cell.querySelector('time')).toBeNull();
      expect(cell.textContent).toBe('未发布');
      const sr = within(cell).getByText('未发布');
      expect(sr).toHaveClass('sr-only');
      expect(cell.textContent?.replace('未发布', '').trim()).toBe('');
    }
  });

  it('CH-214 §6-3 v3: reads Not published in English for a draft taken offline', () => {
    rootStore.locale.setLocale('en-US');
    harness.rows = [row(3, { status: 'DRAFT', publishedAt: '2026-12-15T18:00:00.000Z' })];
    renderAt('/admin/news');
    const table = screen.getAllByRole('table')[0] as HTMLElement;
    const tr = within(table).getByRole('link', { name: '标题3' }).closest('tr') as HTMLElement;
    const cell = tr.querySelectorAll('td')[3] as HTMLElement;
    expect(cell.textContent).toBe('Not published');
    expect(within(cell).getByText('Not published')).toHaveClass('sr-only');
  });

  it('214-9: publishes in place, announces it, and keeps focus on the button', async () => {
    const user = userEvent.setup();
    harness.update.mockResolvedValue({
      ...row(1),
      status: 'PUBLISHED',
      publishedAt: '2026-12-17T02:00:00.000Z',
      updatedAt: '2026-12-17T02:00:00.000Z',
      body: 'x',
    });
    renderAt('/admin/news');
    const button = screen.getAllByRole('button', { name: '发布' })[0] as HTMLElement;
    expect(button).toHaveAccessibleDescription('标题1');
    await user.click(button);
    expect(harness.update).toHaveBeenCalledWith({ slug: 'post-1', status: 'PUBLISHED' });
    await waitFor(() => expect(button).toHaveTextContent('下线'));
    expect(button).toHaveFocus();
    const rowEl = button.closest('tr') as HTMLElement;
    expect(within(rowEl).getByText('已发布')).toBeInTheDocument();
    expect(
      screen.getAllByRole('status').some((node) => node.textContent === '已发布「标题1」'),
    ).toBe(true);
  });

  it('214-10: delete starts on Cancel, Esc returns to the row, success moves to the next row', async () => {
    const user = userEvent.setup();
    harness.remove.mockResolvedValue({ ok: true });
    renderAt('/admin/news');
    const del1 = screen.getByRole('button', { name: '删除「标题1」' });
    await user.click(del1);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus();
    expect(dialog).toHaveTextContent('「标题1」会被删除，无法恢复。');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(del1).toHaveFocus());

    await user.click(del1);
    const again = await screen.findByRole('alertdialog');
    await user.click(within(again).getByRole('button', { name: '删除' }));
    expect(harness.remove).toHaveBeenCalledWith({ slug: 'post-1' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '删除「标题2」' })).toHaveFocus(),
    );
    expect(screen.queryByRole('link', { name: '标题1' })).not.toBeInTheDocument();
  });

  it('6-6: the category delete dialog describes the category with admin.news.categoryDeleteBody', async () => {
    const user = userEvent.setup();
    renderAt('/admin/news');
    await user.click(screen.getByRole('button', { name: '删除「赛事」' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('「赛事」（tour）会被删除，无法恢复。')).toBeInTheDocument();
  });

  it('6-6: the category delete description is translated in English', async () => {
    rootStore.locale.setLocale('en-US');
    const user = userEvent.setup();
    renderAt('/admin/news');
    await user.click(await screen.findByRole('button', { name: 'Delete “赛事”' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByText('"赛事" (tour) will be deleted. This can\'t be undone.'),
    ).toBeInTheDocument();
  });

  it('214-10: keeps the category delete dialog open with an alert while it has articles', async () => {
    const user = userEvent.setup();
    harness.catRemove.mockRejectedValue(trpcError('CONFLICT', 'NEWS_CATEGORY_HAS_ARTICLES'));
    renderAt('/admin/news');
    await user.click(screen.getByRole('button', { name: '删除「赛事」' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '删除' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '栏目下还有文章，先把文章移到别的栏目或删掉',
    );
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('QA-INJECTED-admin');
  });

  it('214-10: the category dialog has visible labels and Esc returns focus to its trigger', async () => {
    const user = userEvent.setup();
    renderAt('/admin/news');
    const trigger = screen.getByRole('button', { name: '新建栏目' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog');
    for (const label of ['名称', 'Slug', '排序']) {
      expect(within(dialog).getByLabelText(new RegExp(label, 'i'))).toBeVisible();
    }
    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());

    const edit = screen.getByRole('button', { name: '编辑「店铺」' });
    await user.click(edit);
    const editDialog = await screen.findByRole('dialog');
    expect(within(editDialog).getByLabelText(/slug/i)).toHaveAttribute('readonly');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(edit).toHaveFocus());
  });
});

describe('/admin/news/new (CH-214 §6-7, §6-8)', () => {
  it('214-11: labels every field, links errors, and focuses the first bad field', async () => {
    const user = userEvent.setup();
    renderAt('/admin/news/new');
    for (const label of ['标题', '摘要', '正文', '来源链接']) {
      expect(screen.getByLabelText(label, { exact: false })).toBeInTheDocument();
    }
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    const title = screen.getByLabelText('标题', { exact: false });
    expect(title).toHaveFocus();
    expect(title).toHaveAttribute('aria-invalid', 'true');
    const describedBy = title.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy.split(' ').at(-1) ?? '')).toHaveTextContent('标题');
    expect(harness.create).not.toHaveBeenCalled();
  });

  it('214-11: shows SLUG_TAKEN under the slug field and focuses it', async () => {
    const user = userEvent.setup();
    harness.create.mockRejectedValue(trpcError('CONFLICT', 'SLUG_TAKEN'));
    renderAt('/admin/news/new');
    await user.type(screen.getByLabelText('标题', { exact: false }), '新文章');
    await user.type(screen.getByLabelText(/slug/i), 'taken-slug');
    await user.type(screen.getByLabelText('摘要', { exact: false }), '摘要');
    await user.type(screen.getByLabelText('正文', { exact: false }), '正文');
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    const slug = screen.getByLabelText(/slug/i);
    await waitFor(() => expect(slug).toHaveFocus());
    expect(screen.getByText('这个 slug 已被占用')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('QA-INJECTED-admin');
  });

  it('maps the server body limit to the 20000 copy', async () => {
    const user = userEvent.setup();
    harness.create.mockRejectedValue(
      trpcError('BAD_REQUEST', undefined, { body: ['body_too_long'] }),
    );
    renderAt('/admin/news/new');
    await user.type(screen.getByLabelText('标题', { exact: false }), '新文章');
    await user.type(screen.getByLabelText(/slug/i), 'ok-slug');
    await user.type(screen.getByLabelText('摘要', { exact: false }), '摘要');
    await user.type(screen.getByLabelText('正文', { exact: false }), '正文');
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('正文最多 20000 个字符')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('正文', { exact: false })).toHaveFocus());
  });
});
