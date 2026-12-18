import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { rootStore } from '../stores/root-store';
import { NewsDetailPage } from './news-detail';

const INJECTED = 'QA-INJECTED-detail';

const state = {
  data: undefined as Record<string, unknown> | undefined,
  isLoading: false,
  errorCode: null as string | null,
  refetch: vi.fn(),
};
const inputs: unknown[] = [];

vi.mock('../lib/trpc', () => ({
  clearActiveQueryClient: vi.fn(),
  trpc: {
    search: {
      global: {
        useQuery: () => ({ data: undefined, isFetching: false, isError: false, isSuccess: false }),
      },
    },
    news: {
      bySlug: {
        useQuery: (input: unknown) => {
          inputs.push(input);
          const isError = state.errorCode !== null;
          return {
            data: state.data,
            isLoading: state.isLoading,
            isPending: state.isLoading || isError,
            isFetching: state.isLoading,
            isError,
            error: isError ? { message: INJECTED, data: { code: state.errorCode } } : null,
            errorUpdateCount: isError ? 1 : 0,
            dataUpdatedAt: state.data ? 1 : 0,
            refetch: state.refetch,
          };
        },
      },
    },
  },
}));

const BODY = [
  '# 一级',
  '## 二级',
  '### 三级',
  '#### 四级',
  '',
  '<script>window.__pwned = 1</script>',
  '',
  '<img src="https://x.example/a.png" onerror="alert(1)">',
  '',
  '![http](http://insecure.example/a.png) ![https](https://secure.example/b.png)',
  '',
  '[外链](https://example.com/very/long/path)',
].join('\n');

function article(partial: Record<string, unknown> = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    slug: 'spring-cup',
    title: '春季杯赛程公布',
    summary: '赛程与报名方式',
    coverUrl: 'https://img.example/cover.png',
    status: 'PUBLISHED',
    publishedAt: '2026-12-16T18:00:00.000Z',
    sourceUrl: 'https://source.example/post',
    createdAt: '2026-12-16T18:00:00.000Z',
    updatedAt: '2026-12-16T18:00:00.000Z',
    category: { slug: 'tour', name: '赛事' },
    body: BODY,
    ...partial,
  };
}

function renderDetail(path = '/news/spring-cup') {
  const router = createMemoryRouter([{ path: '/news/:slug', element: <NewsDetailPage /> }], {
    initialEntries: [path],
  });
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  rootStore.locale.setLocale('zh-CN');
  state.data = undefined;
  state.isLoading = false;
  state.errorCode = null;
  state.refetch = vi.fn();
  inputs.length = 0;
});

describe('/news/:slug (CH-214 §4)', () => {
  it('renders the article with one h1, a category link, and the Shanghai date', () => {
    state.data = article();
    renderDetail();
    expect(inputs.at(-1)).toEqual({ slug: 'spring-cup' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('春季杯赛程公布');
    expect(screen.getByText('2026年12月17日').tagName).toBe('TIME');
    expect(screen.getByRole('link', { name: '赛事' })).toHaveAttribute(
      'href',
      '/news?category=tour',
    );
    expect(screen.getByText('赛程与报名方式')).toHaveClass('text-lg', 'text-neutral-600');
    expect(document.title).toContain('春季杯赛程公布');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('renders the body through MarkdownView news: sanitized, https images only, h2 then h3', () => {
    state.data = article();
    const { container } = renderDetail();
    const body = container.querySelector('article .max-w-3xl');
    if (!(body instanceof HTMLElement)) throw new Error('body missing');
    const levels = within(body)
      .getAllByRole('heading')
      .map((heading) => [heading.tagName, heading.textContent]);
    expect(levels).toEqual([
      ['H2', '一级'],
      ['H2', '二级'],
      ['H3', '三级'],
      ['H4', '四级'],
    ]);
    expect(body.querySelector('script')).toBeNull();
    expect(body.innerHTML).not.toContain('onerror');
    expect(body.querySelector('img[src^="http:"]')).toBeNull();
    expect(body.querySelector('img[src="https://secure.example/b.png"]')).not.toBeNull();
    const link = within(body).getByRole('link', { name: /外链/ });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.querySelector('.sr-only')).not.toBeNull();
  });

  it('links the source in a new tab with an sr-only hint', () => {
    state.data = article();
    renderDetail();
    const source = screen.getByRole('link', { name: /来源/ });
    expect(source).toHaveAttribute('href', 'https://source.example/post');
    expect(source).toHaveAttribute('target', '_blank');
    expect(source).toHaveAttribute('rel', 'noopener noreferrer');
    expect(source).toHaveClass('text-link', 'inline-flex', 'min-h-6');
    expect(source.querySelector('.sr-only')).not.toBeNull();
  });

  it('shows the draft preview bar with an edit link and the draft label in place of the date', () => {
    state.data = article({ status: 'DRAFT', publishedAt: null, sourceUrl: null });
    renderDetail();
    const bar = screen.getByRole('status');
    expect(bar).toHaveTextContent('草稿预览，只有管理员能看到');
    expect(bar).toHaveClass('border-warning-border', 'bg-warning-soft', 'text-warning');
    expect(within(bar).getByRole('link', { name: '编辑' })).toHaveAttribute(
      'href',
      '/admin/news/spring-cup/edit',
    );
    expect(screen.getByText('草稿')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /来源/ })).not.toBeInTheDocument();
  });

  it('shows the draft preview edit link when the page loads directly, without admin copy registered', async () => {
    // After the admin copy split, admin.* copy is registered only by admin
    // routes. A direct load or refresh of the draft preview has never visited
    // an admin page, so the link must get its copy from this page's own chunk.
    vi.resetModules();
    const { dictionaries } = await import('@repo/shared');
    for (const locale of ['zh-CN', 'en-US'] as const) {
      delete dictionaries[locale]['admin.action.edit'];
    }
    const { NewsDetailPage: FreshDetailPage } = await import('./news-detail');
    state.data = article({ status: 'DRAFT', publishedAt: null, sourceUrl: null });
    const router = createMemoryRouter([{ path: '/news/:slug', element: <FreshDetailPage /> }], {
      initialEntries: ['/news/spring-cup'],
    });
    render(<RouterProvider router={router} />);
    const bar = screen.getByRole('status');
    expect(within(bar).getByRole('link', { name: '编辑' })).toHaveAttribute(
      'href',
      '/admin/news/spring-cup/edit',
    );
    expect(document.body.textContent).not.toContain('admin.action.edit');
  });

  it('shows the 404 copy as the h1 with a way back and no retry', () => {
    state.errorCode = 'NOT_FOUND';
    renderDetail();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('文章不存在或已下线');
    expect(screen.getByRole('link', { name: '返回资讯' })).toHaveAttribute('href', '/news');
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(INJECTED);
  });

  it('shows fixed error copy for a 500 and retries', async () => {
    const user = userEvent.setup();
    state.errorCode = 'INTERNAL_SERVER_ERROR';
    renderDetail();
    const alert = screen.getByRole('alert');
    expect(within(alert).getByRole('heading', { level: 1 })).toHaveTextContent('文章加载失败');
    expect(document.body.textContent).not.toContain(INJECTED);
    await user.click(within(alert).getByRole('button', { name: '重试' }));
    expect(state.refetch).toHaveBeenCalled();
  });

  it('shows a title block and six body lines while loading', () => {
    state.isLoading = true;
    renderDetail();
    const busy = document.querySelector('[aria-busy="true"]');
    expect(busy).not.toBeNull();
    expect(busy?.querySelectorAll('.max-w-3xl > div')).toHaveLength(6);
  });

  it('uses English copy', () => {
    rootStore.locale.setLocale('en-US');
    state.data = article();
    renderDetail();
    expect(screen.getByText('Dec 17, 2026')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Source/ })).toBeInTheDocument();
  });
});
