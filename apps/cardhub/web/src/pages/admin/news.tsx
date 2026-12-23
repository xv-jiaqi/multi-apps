import '../../lib/news-admin-copy';
import { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { Link } from 'react-router';
import { t, type ArticleStatusValue } from '@repo/shared';
import { Button, SegmentedControl } from '@repo/ui-web';
import { Breadcrumbs } from '../../components/breadcrumbs';
import { PageMeta } from '../../components/page-meta';
import { PageShell } from '../../components/page-shell';
import { AdminGate, useReportForbidden } from '../../components/admin/admin-gate';
import {
  AdminEmpty,
  AdminErrorBox,
  AdminStatus,
  AdminTable,
  AdminTableHead,
  AdminTh,
  actionClass,
} from '../../components/admin/admin-table';
import { formatUpdatedAt, isAccessRevoked } from '../../components/admin/catalog-utils';
import {
  NewsCategoryDialog,
  NewsDeleteDialog,
  type NewsCategoryRow,
} from '../../components/admin/news-dialogs';
import { useAdminNotice } from '../../components/admin/use-admin-notice';
import { queryFallback, useFocusOnRecovery } from '../../components/retry-button';
import { formatNewsDate, type NewsListItem } from '../../lib/news';
import { newsAdminCode, trpcCode } from '../../lib/news-admin';
import { trpc } from '../../lib/trpc';
import { useStores } from '../../stores/root-store';

type StatusFilter = 'all' | ArticleStatusValue;
type Translate = (key: string, vars?: Record<string, string | number>) => string;

const PAGE_SIZE = 50;

function SkeletonRows({ columns }: { columns: number }) {
  return (
    <tbody>
      {Array.from({ length: 4 }, (_, row) => (
        <tr key={row}>
          {Array.from({ length: columns }, (_, cell) => (
            <td key={cell} className="px-3 py-3">
              <span className="block h-4 animate-pulse motion-reduce:animate-none rounded bg-neutral-200" />
            </td>
          ))}
        </tr>
      ))}
    </tbody>
  );
}

/** Next row after the removed one, else the one before it, else null (CH-214 §6-5). */
function neighbourAfterRemoval<T extends { id: string }>(rows: T[], id: string): string | null {
  const index = rows.findIndex((row) => row.id === id);
  if (index < 0) return null;
  return rows[index + 1]?.id ?? rows[index - 1]?.id ?? null;
}

export const AdminNewsPage = observer(function AdminNewsPage() {
  const { locale } = useStores();
  const tt = (key: string) => t(locale.locale, key);
  return (
    <PageShell>
      <PageMeta title={tt('admin.news.title')} />
      <div className="space-y-6">
        <Breadcrumbs
          items={[
            { label: tt('breadcrumb.home'), to: '/' },
            { label: tt('nav.admin') },
            { label: tt('admin.news.title') },
          ]}
        />
        <AdminGate>
          <AdminNewsBody />
        </AdminGate>
      </div>
    </PageShell>
  );
});

const AdminNewsBody = observer(function AdminNewsBody() {
  const { locale } = useStores();
  const tt: Translate = (key, vars) => t(locale.locale, key, vars);
  const { notice, statusRef } = useAdminNotice();
  const createRef = useRef<HTMLAnchorElement>(null);
  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <h1
          tabIndex={-1}
          className="text-3xl font-bold tracking-tight text-neutral-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {tt('admin.news.title')}
        </h1>
        <Button asChild>
          <Link ref={createRef} to="/admin/news/new" className="scroll-mt-20">
            {tt('admin.news.new')}
          </Link>
        </Button>
      </header>
      <AdminStatus message={notice} statusRef={statusRef} />
      <ArticlesSection tt={tt} createRef={createRef} />
      <CategoriesSection tt={tt} />
    </div>
  );
});

const ArticlesSection = observer(function ArticlesSection({
  tt,
  createRef,
}: {
  tt: Translate;
  createRef: React.RefObject<HTMLAnchorElement | null>;
}) {
  const { locale } = useStores();
  const reportForbidden = useReportForbidden();
  const utils = trpc.useUtils();
  const [filter, setFilter] = useState<StatusFilter>('all');
  const query = trpc.admin.news.list.useInfiniteQuery(
    { limit: PAGE_SIZE, ...(filter === 'all' ? {} : { status: filter }) },
    { getNextPageParam: (last) => last.nextCursor ?? undefined },
  );
  const update = trpc.admin.news.update.useMutation();
  const remove = trpc.admin.news.delete.useMutation();
  const [overrides, setOverrides] = useState<Record<string, Partial<NewsListItem>>>({});
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<string | null>(null);
  const [rowStatus, setRowStatus] = useState<{ id: number; text: string } | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const statusSeq = useRef(0);
  const [deleting, setDeleting] = useState<NewsListItem | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteRefs = useRef(new Map<string, HTMLButtonElement>());
  const focusId = useRef<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const items = (query.data?.pages.flatMap((page) => page.items) ?? [])
    .filter((item) => !removed.has(item.id))
    .map((item) => ({ ...item, ...overrides[item.id] }));
  const view = query.data ? 'ready' : queryFallback(query);
  const revoked = query.isError && isAccessRevoked(query.error);
  useFocusOnRecovery(view, headingRef);

  useEffect(() => {
    if (revoked) reportForbidden();
  }, [reportForbidden, revoked]);

  const announce = (text: string) => {
    statusSeq.current += 1;
    setRowStatus({ id: statusSeq.current, text });
  };

  // §6-4: no dialog; the row updates in place and focus stays on the button.
  const toggleStatus = async (item: NewsListItem) => {
    if (pending) return;
    const status: ArticleStatusValue = item.status === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED';
    setPending(item.id);
    setRowError(null);
    try {
      const saved = await update.mutateAsync({ slug: item.slug, status });
      setOverrides((current) => ({
        ...current,
        [item.id]: {
          status: saved.status,
          publishedAt: saved.publishedAt,
          updatedAt: saved.updatedAt,
        },
      }));
      announce(
        tt(saved.status === 'PUBLISHED' ? 'admin.news.published' : 'admin.news.unpublished', {
          title: item.title,
        }),
      );
      void utils.news.invalidate();
    } catch (error) {
      if (isAccessRevoked(error)) {
        reportForbidden();
      } else if (trpcCode(error) === 'NOT_FOUND') {
        setRemoved((current) => new Set(current).add(item.id));
      } else {
        setRowError(tt('admin.saveFailed'));
      }
    } finally {
      setPending(null);
    }
  };

  const closeDialog = (nextFocus: string | null) => {
    focusId.current = nextFocus;
    setDeleting(null);
    setDeleteError(null);
  };

  const confirmDelete = async () => {
    if (!deleting || remove.isPending) return;
    setDeleteError(null);
    try {
      await remove.mutateAsync({ slug: deleting.slug });
    } catch (error) {
      if (isAccessRevoked(error)) {
        reportForbidden();
        closeDialog(null);
        return;
      }
      // NOT_FOUND counts as deleted (§6-5).
      if (trpcCode(error) !== 'NOT_FOUND') {
        setDeleteError(tt('admin.deleteFailed'));
        return;
      }
    }
    const next = neighbourAfterRemoval(items, deleting.id);
    setRemoved((current) => new Set(current).add(deleting.id));
    void utils.news.invalidate();
    void utils.admin.newsCategories.list.invalidate();
    closeDialog(next ?? 'create');
  };

  return (
    <section aria-labelledby="admin-news-articles" className="space-y-4">
      <h2
        id="admin-news-articles"
        ref={headingRef}
        tabIndex={-1}
        className="text-lg font-semibold text-neutral-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        {tt('admin.news.articles')}
      </h2>
      <SegmentedControl
        legend={tt('admin.news.status')}
        name="admin-news-status"
        value={filter}
        onValueChange={(value) => {
          if (value === 'all' || value === 'PUBLISHED' || value === 'DRAFT') setFilter(value);
        }}
        options={[
          { value: 'all', label: tt('admin.news.filterAll') },
          { value: 'PUBLISHED', label: tt('admin.news.status.published') },
          { value: 'DRAFT', label: tt('admin.news.status.draft') },
        ]}
      />
      <p className="sr-only" role="status">
        {rowStatus ? <span key={rowStatus.id}>{rowStatus.text}</span> : null}
      </p>
      {rowError ? (
        <p
          role="alert"
          className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger"
        >
          {rowError}
        </p>
      ) : null}
      {view === 'error' ? (
        revoked ? null : (
          <AdminErrorBox
            title={tt('news.loadError')}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
            retryLabel={tt('state.retry')}
            retryingLabel={tt('state.retrying')}
          />
        )
      ) : view === 'loading' ? (
        <AdminTable caption={tt('admin.news.articles')} busy contained>
          <AdminTableHead>
            <AdminTh className="whitespace-normal">{tt('admin.col.title')}</AdminTh>
            <AdminTh className="whitespace-normal">{tt('admin.news.col.status')}</AdminTh>
            <AdminTh className="whitespace-normal">{tt('admin.col.actions')}</AdminTh>
          </AdminTableHead>
          <SkeletonRows columns={3} />
        </AdminTable>
      ) : items.length === 0 && !query.hasNextPage ? (
        <AdminEmpty>{tt('admin.news.empty')}</AdminEmpty>
      ) : (
        <>
          <AdminTable caption={tt('admin.news.articles')} labelledBy="admin-news-articles">
            <AdminTableHead>
              <AdminTh>{tt('admin.col.title')}</AdminTh>
              <AdminTh>{tt('admin.news.col.category')}</AdminTh>
              <AdminTh>{tt('admin.news.col.status')}</AdminTh>
              <AdminTh>{tt('admin.news.col.published')}</AdminTh>
              <AdminTh>{tt('admin.news.col.updated')}</AdminTh>
              <AdminTh>{tt('admin.col.actions')}</AdminTh>
            </AdminTableHead>
            <tbody className="divide-y divide-neutral-200">
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="px-3 py-2 font-medium text-neutral-900">
                    <Link
                      id={`admin-news-row-${item.id}`}
                      to={`/admin/news/${item.slug}/edit`}
                      className={`${actionClass} scroll-mt-20 text-link hover:underline wrap-anywhere`}
                    >
                      {item.title}
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-neutral-800 wrap-anywhere">
                    {item.category?.name ?? ''}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-neutral-800">
                    {item.status === 'PUBLISHED'
                      ? tt('admin.news.status.published')
                      : tt('admin.news.status.draft')}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums text-neutral-800">
                    {item.status === 'PUBLISHED' && item.publishedAt ? (
                      <time dateTime={item.publishedAt}>
                        {formatNewsDate(locale.locale, item.publishedAt)}
                      </time>
                    ) : (
                      <span className="sr-only">{tt('admin.news.notPublished')}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums text-neutral-800">
                    <time dateTime={item.updatedAt}>
                      {formatUpdatedAt(item.updatedAt, locale.locale)}
                    </time>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-2">
                      <Link
                        to={`/admin/news/${item.slug}/edit`}
                        className={`${actionClass} scroll-mt-20 text-link hover:underline`}
                        aria-label={tt('admin.action.editAria', { name: item.title })}
                      >
                        {tt('admin.action.edit')}
                      </Link>
                      <a
                        href={`/news/${item.slug}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-describedby={`admin-news-row-${item.id}`}
                        className={`${actionClass} relative scroll-mt-20 text-link hover:underline`}
                      >
                        {tt('admin.news.preview')}
                        <span className="sr-only">{tt('a11y.newTab')}</span>
                      </a>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-6 scroll-mt-20"
                        aria-disabled={pending === item.id || undefined}
                        aria-busy={pending === item.id || undefined}
                        aria-describedby={`admin-news-row-${item.id}`}
                        onClick={() => void toggleStatus(item)}
                      >
                        {item.status === 'PUBLISHED'
                          ? tt('admin.news.unpublish')
                          : tt('admin.news.publish')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-6 scroll-mt-20"
                        aria-label={tt('admin.action.deleteAria', { name: item.title })}
                        ref={(node) => {
                          if (node) deleteRefs.current.set(item.id, node);
                          else deleteRefs.current.delete(item.id);
                        }}
                        onClick={() => {
                          setDeleteError(null);
                          setDeleting(item);
                        }}
                      >
                        {tt('admin.action.delete')}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </AdminTable>
          {query.isFetchNextPageError ? (
            <AdminErrorBox
              title={tt('news.loadError')}
              onRetry={() => void query.fetchNextPage()}
              retrying={query.isFetchingNextPage}
              retryLabel={tt('state.retry')}
              retryingLabel={tt('state.retrying')}
            />
          ) : query.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                className="scroll-mt-20"
                aria-disabled={query.isFetchingNextPage || undefined}
                aria-busy={query.isFetchingNextPage || undefined}
                onClick={() => {
                  if (query.isFetchingNextPage) return;
                  void query.fetchNextPage();
                }}
              >
                {query.isFetchingNextPage ? tt('state.loading') : tt('me.loadMore')}
              </Button>
            </div>
          ) : null}
        </>
      )}
      <NewsDeleteDialog
        open={deleting !== null}
        title={tt('admin.news.deleteTitle')}
        description={deleting ? tt('admin.news.deleteBody', { title: deleting.title }) : ''}
        busy={remove.isPending}
        error={deleteError}
        onOpenChange={(open) => {
          if (open || focusId.current) return;
          closeDialog(deleting?.id ?? null);
        }}
        onConfirm={() => void confirmDelete()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = focusId.current;
          focusId.current = null;
          if (target === 'create') createRef.current?.focus();
          else if (target) deleteRefs.current.get(target)?.focus();
        }}
      />
    </section>
  );
});

const CategoriesSection = observer(function CategoriesSection({ tt }: { tt: Translate }) {
  const reportForbidden = useReportForbidden();
  const utils = trpc.useUtils();
  const query = trpc.admin.newsCategories.list.useQuery();
  const remove = trpc.admin.newsCategories.delete.useMutation();
  const view = query.data ? 'ready' : queryFallback(query);
  const revoked = query.isError && isAccessRevoked(query.error);
  const rows = query.data ?? [];
  const newRef = useRef<HTMLButtonElement>(null);
  const editRefs = useRef(new Map<string, HTMLButtonElement>());
  const deleteRefs = useRef(new Map<string, HTMLButtonElement>());
  const [dialog, setDialog] = useState<{ editing: NewsCategoryRow | null } | null>(null);
  const [deleting, setDeleting] = useState<NewsCategoryRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const focusId = useRef<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Not useAdminNotice: that one takes focus, and §6-6 returns focus to the trigger.
  const [saved, setSaved] = useState<{ id: number; text: string } | null>(null);
  const savedSeq = useRef(0);
  useFocusOnRecovery(view, headingRef);

  useEffect(() => {
    if (revoked) reportForbidden();
  }, [reportForbidden, revoked]);

  const openDialog = (editing: NewsCategoryRow | null) => {
    triggerRef.current = editing ? (editRefs.current.get(editing.id) ?? null) : newRef.current;
    setDialog({ editing });
  };

  const closeDelete = (nextFocus: string | null) => {
    focusId.current = nextFocus;
    setDeleting(null);
    setDeleteError(null);
  };

  const confirmDelete = async () => {
    if (!deleting || remove.isPending) return;
    setDeleteError(null);
    try {
      await remove.mutateAsync({ slug: deleting.slug });
    } catch (error) {
      if (isAccessRevoked(error)) {
        reportForbidden();
        closeDelete(null);
        return;
      }
      if (newsAdminCode(error) === 'NEWS_CATEGORY_HAS_ARTICLES') {
        setDeleteError(tt('admin.news.categoryHasArticles'));
        return;
      }
      if (trpcCode(error) !== 'NOT_FOUND') {
        setDeleteError(tt('admin.deleteFailed'));
        return;
      }
    }
    const next = neighbourAfterRemoval(rows, deleting.id);
    await utils.admin.newsCategories.list.invalidate();
    void utils.news.categories.list.invalidate();
    closeDelete(next ?? 'create');
  };

  return (
    <section aria-labelledby="admin-news-categories" className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h2
          id="admin-news-categories"
          ref={headingRef}
          tabIndex={-1}
          className="text-lg font-semibold text-neutral-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {tt('admin.news.categories')}
        </h2>
        <Button
          ref={newRef}
          type="button"
          variant="outline"
          className="scroll-mt-20"
          onClick={() => openDialog(null)}
        >
          {tt('admin.news.categoryNew')}
        </Button>
      </div>
      <p role="status" className={saved ? 'text-sm text-success' : 'sr-only'}>
        {saved ? <span key={saved.id}>{saved.text}</span> : null}
      </p>
      {view === 'error' ? (
        revoked ? null : (
          <AdminErrorBox
            title={tt('state.error')}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
            retryLabel={tt('state.retry')}
            retryingLabel={tt('state.retrying')}
          />
        )
      ) : view === 'loading' ? (
        <AdminTable caption={tt('admin.news.categories')} busy contained>
          <AdminTableHead>
            <AdminTh className="whitespace-normal">{tt('admin.field.name')}</AdminTh>
            <AdminTh className="whitespace-normal">{tt('admin.col.actions')}</AdminTh>
          </AdminTableHead>
          <SkeletonRows columns={2} />
        </AdminTable>
      ) : rows.length === 0 ? (
        <AdminEmpty>{tt('admin.news.categoriesEmpty')}</AdminEmpty>
      ) : (
        <AdminTable caption={tt('admin.news.categories')} labelledBy="admin-news-categories">
          <AdminTableHead>
            <AdminTh>{tt('admin.field.name')}</AdminTh>
            <AdminTh>{tt('admin.col.slug')}</AdminTh>
            <AdminTh align="right">{tt('admin.field.sortOrder')}</AdminTh>
            <AdminTh align="right">{tt('admin.news.col.count')}</AdminTh>
            <AdminTh>{tt('admin.col.actions')}</AdminTh>
          </AdminTableHead>
          <tbody className="divide-y divide-neutral-200">
            {rows.map((row) => (
              <tr key={row.id}>
                <td className="px-3 py-2 font-medium text-neutral-900 wrap-anywhere">{row.name}</td>
                <td className="px-3 py-2 font-mono text-neutral-800 wrap-anywhere">{row.slug}</td>
                <td className="px-3 py-2 text-right tabular-nums text-neutral-800">
                  {row.sortOrder}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-neutral-800">
                  {row.articleCount}
                </td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="min-h-6 scroll-mt-20"
                      aria-label={tt('admin.action.editAria', { name: row.name })}
                      ref={(node) => {
                        if (node) editRefs.current.set(row.id, node);
                        else editRefs.current.delete(row.id);
                      }}
                      onClick={() => openDialog(row)}
                    >
                      {tt('admin.action.edit')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="min-h-6 scroll-mt-20"
                      aria-label={tt('admin.action.deleteAria', { name: row.name })}
                      ref={(node) => {
                        if (node) deleteRefs.current.set(row.id, node);
                        else deleteRefs.current.delete(row.id);
                      }}
                      onClick={() => {
                        setDeleteError(null);
                        setDeleting(row);
                      }}
                    >
                      {tt('admin.action.delete')}
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </AdminTable>
      )}
      <NewsCategoryDialog
        open={dialog !== null}
        editing={dialog?.editing ?? null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        onSaved={() => {
          setDialog(null);
          void utils.admin.newsCategories.list.invalidate();
          void utils.news.categories.list.invalidate();
          void utils.admin.news.list.invalidate();
          savedSeq.current += 1;
          setSaved({ id: savedSeq.current, text: tt('admin.releases.saved') });
        }}
        onForbidden={() => {
          setDialog(null);
          reportForbidden();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          triggerRef.current?.focus();
        }}
      />
      <NewsDeleteDialog
        open={deleting !== null}
        title={tt('admin.news.categoryDeleteTitle')}
        description={
          deleting
            ? tt('admin.news.categoryDeleteBody', { name: deleting.name, slug: deleting.slug })
            : ''
        }
        busy={remove.isPending}
        error={deleteError}
        onOpenChange={(open) => {
          if (open || focusId.current) return;
          closeDelete(deleting?.id ?? null);
        }}
        onConfirm={() => void confirmDelete()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = focusId.current;
          focusId.current = null;
          if (target === 'create') newRef.current?.focus();
          else if (target) deleteRefs.current.get(target)?.focus();
        }}
      />
    </section>
  );
});
