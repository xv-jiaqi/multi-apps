import { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useSearchParams } from 'react-router';
import { NEWS_LIST_LIMIT_DEFAULT, t } from '@repo/shared';
import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@repo/ui-web';
import { Breadcrumbs } from '../components/breadcrumbs';
import { dataErrorRetryClassName, ErrorBox } from '../components/error-box';
import { NewsRow } from '../components/news-row';
import { PageMeta } from '../components/page-meta';
import { PageShell } from '../components/page-shell';
import { queryFallback, useFocusOnRecovery, type QueryView } from '../components/retry-button';
import { trpc } from '../lib/trpc';
import { useStores } from '../stores/root-store';

const ALL_CATEGORIES = 'all';

function NewsListSkeleton() {
  return (
    <ul aria-busy="true" className="space-y-3">
      {Array.from({ length: 4 }, (_, row) => (
        <li
          key={row}
          className="h-24 animate-pulse motion-reduce:animate-none rounded-2xl border border-card/60 bg-card/50"
        />
      ))}
    </ul>
  );
}

export const NewsListPage = observer(function NewsListPage() {
  const { locale } = useStores();
  const tt = (key: string, vars?: Record<string, string | number>) => t(locale.locale, key, vars);
  const [searchParams, setSearchParams] = useSearchParams();
  const categoryParam = searchParams.get('category') ?? '';
  const categoriesQuery = trpc.news.categories.list.useQuery();
  const categories = categoriesQuery.data;
  const activeCategory = categories?.find((item) => item.slug === categoryParam);
  // Same rule as the calendar: with a category in the URL, wait for the list so
  // the unfiltered feed never flashes. If it fails, send the raw slug (§3-2).
  const waitingForCategories = Boolean(categoryParam) && categoriesQuery.isPending;
  const categorySlug = categories ? activeCategory?.slug : categoryParam || undefined;
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!categories || !categoryParam || activeCategory) return;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('category');
        return next;
      },
      { replace: true },
    );
  }, [activeCategory, categories, categoryParam, setSearchParams]);

  const replaceCategory = (value: string) => {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value === ALL_CATEGORIES) next.delete('category');
        else next.set('category', value);
        return next;
      },
      { replace: true },
    );
  };

  const query = trpc.news.list.useInfiniteQuery(
    { limit: NEWS_LIST_LIMIT_DEFAULT, ...(categorySlug ? { categorySlug } : {}) },
    {
      enabled: !waitingForCategories,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    },
  );
  // A failed "load more" keeps the rows on screen; only a first load without
  // data falls back to the error box. Error is checked before loading.
  const view: QueryView = waitingForCategories
    ? 'loading'
    : query.data
      ? 'ready'
      : queryFallback(query);
  useFocusOnRecovery(view, contentRef);
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const pageCount = query.data?.pages.length ?? 0;

  // §7-2: announce after the first load, a category switch, and each load
  // more. A new id re-announces the same count.
  const [status, setStatus] = useState<{ id: number; text: string } | null>(null);
  const statusId = useRef(0);
  const count = items.length;
  useEffect(() => {
    if (view !== 'ready') return;
    statusId.current += 1;
    setStatus({ id: statusId.current, text: t(locale.locale, 'news.status', { count }) });
  }, [view, categorySlug, pageCount, count, locale.locale]);

  const loadMoreFailed = query.isFetchNextPageError;
  const loadingMore = query.isFetchingNextPage;

  return (
    <PageShell>
      <PageMeta title={tt('nav.news')} />
      <div className="space-y-6">
        <Breadcrumbs
          items={[{ label: tt('breadcrumb.home'), to: '/' }, { label: tt('nav.news') }]}
        />
        <h1
          tabIndex={-1}
          className="text-3xl font-bold tracking-tight text-neutral-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {tt('nav.news')}
        </h1>
        <div className="w-full sm:w-48">
          <label htmlFor="news-category" className="text-sm font-medium text-neutral-800">
            {tt('news.filter.category')}
          </label>
          <Select
            value={activeCategory ? activeCategory.slug : ALL_CATEGORIES}
            onValueChange={replaceCategory}
            disabled={!categoriesQuery.isSuccess}
          >
            <SelectTrigger id="news-category" size="sm" className="w-full scroll-mt-20">
              <span className="min-w-0 truncate">
                <SelectValue />
              </span>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_CATEGORIES}>{tt('news.filter.all')}</SelectItem>
              {(categories ?? []).map((category) => (
                <SelectItem key={category.slug} value={category.slug}>
                  {category.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="sr-only" role="status">
          {status ? <span key={status.id}>{status.text}</span> : null}
        </p>
        <div
          ref={contentRef}
          tabIndex={-1}
          className="focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {view === 'loading' ? <NewsListSkeleton /> : null}
          {view === 'error' ? (
            <ErrorBox
              title={tt('news.loadError')}
              retryLabel={tt('state.retry')}
              retryingLabel={tt('state.retrying')}
              retrying={query.isFetching}
              retry={() => {
                void query.refetch();
              }}
              retryClassName={dataErrorRetryClassName}
            />
          ) : null}
          {view === 'ready' && items.length === 0 ? (
            <div className="space-y-2 rounded-lg border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-600">
              <p>{categorySlug ? tt('news.emptyCategory') : tt('news.empty')}</p>
              {categorySlug ? (
                <Button
                  type="button"
                  variant="link"
                  className="min-h-6 scroll-mt-20 px-0"
                  onClick={() => replaceCategory(ALL_CATEGORIES)}
                >
                  {tt('news.showAllCategories')}
                </Button>
              ) : null}
            </div>
          ) : null}
          {view === 'ready' && items.length > 0 ? (
            <div className="space-y-4">
              <ul className="divide-y divide-neutral-200">
                {items.map((item) => (
                  <li key={item.id}>
                    <NewsRow item={item} locale={locale.locale} titleLevel="h2" />
                  </li>
                ))}
              </ul>
              {query.hasNextPage ? (
                <div className="space-y-2">
                  {loadMoreFailed && !loadingMore ? (
                    <p
                      role="alert"
                      className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-center text-xs text-danger"
                    >
                      {tt('news.loadError')}
                    </p>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    className="mx-auto flex scroll-mt-20"
                    aria-disabled={loadingMore || undefined}
                    aria-busy={loadingMore || undefined}
                    onClick={() => {
                      if (loadingMore) return;
                      void query.fetchNextPage();
                    }}
                  >
                    {loadingMore ? tt('state.loading') : tt('forum.list.loadMore')}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </PageShell>
  );
});
