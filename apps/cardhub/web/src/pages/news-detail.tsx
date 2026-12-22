import '../lib/news-admin-copy';
import { useRef } from 'react';
import { observer } from 'mobx-react-lite';
import { Link, useParams } from 'react-router';
import { t } from '@repo/shared';
import { Artwork } from '../components/artwork';
import { Breadcrumbs } from '../components/breadcrumbs';
import { dataErrorRetryClassName, ErrorBox } from '../components/error-box';
import { MarkdownView } from '../components/markdown-view';
import { PageMeta } from '../components/page-meta';
import { PageShell } from '../components/page-shell';
import { queryFallback, useFocusOnRecovery } from '../components/retry-button';
import { formatNewsDate, isNotFoundError } from '../lib/news';
import { trpc } from '../lib/trpc';
import { useStores } from '../stores/root-store';

const linkClass =
  'inline-flex min-h-6 items-center rounded text-link hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 scroll-mt-20';

function NewsDetailSkeleton() {
  return (
    <div aria-busy="true" className="space-y-4">
      <div className="h-9 w-2/3 animate-pulse motion-reduce:animate-none rounded bg-card/50" />
      <div className="h-4 w-40 animate-pulse motion-reduce:animate-none rounded bg-card/50" />
      <div className="max-w-3xl space-y-3 pt-4">
        {Array.from({ length: 6 }, (_, line) => (
          <div
            key={line}
            className="h-4 animate-pulse motion-reduce:animate-none rounded bg-card/50"
          />
        ))}
      </div>
    </div>
  );
}

export const NewsDetailPage = observer(function NewsDetailPage() {
  const { locale } = useStores();
  const tt = (key: string, vars?: Record<string, string | number>) => t(locale.locale, key, vars);
  const { slug = '' } = useParams();
  const query = trpc.news.bySlug.useQuery({ slug });
  const view = query.data ? 'ready' : queryFallback(query);
  const contentRef = useRef<HTMLDivElement>(null);
  useFocusOnRecovery(view, contentRef);
  const notFound = view === 'error' && isNotFoundError(query.error);
  const article = view === 'ready' ? query.data : undefined;
  const crumbs = [
    { label: tt('breadcrumb.home'), to: '/' },
    { label: tt('nav.news'), to: '/news' },
    ...(article ? [{ label: article.title }] : []),
  ];

  return (
    <PageShell>
      {article ? (
        <PageMeta title={article.title} description={article.summary} />
      ) : (
        <PageMeta title={notFound ? tt('news.detail.notFound') : tt('nav.news')} />
      )}
      <div
        ref={contentRef}
        tabIndex={-1}
        className="space-y-6 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <Breadcrumbs items={crumbs} />
        {view === 'loading' ? <NewsDetailSkeleton /> : null}
        {notFound ? (
          <div className="space-y-3">
            <h1 className="text-3xl font-bold tracking-tight text-neutral-900">
              {tt('news.detail.notFound')}
            </h1>
            <Link to="/news" className={linkClass}>
              {tt('news.detail.back')}
            </Link>
          </div>
        ) : null}
        {view === 'error' && !notFound ? (
          <ErrorBox
            title={tt('news.detail.loadError')}
            headingAs="h1"
            retryLabel={tt('state.retry')}
            retryingLabel={tt('state.retrying')}
            retrying={query.isFetching}
            retry={() => {
              void query.refetch();
            }}
            retryClassName={dataErrorRetryClassName}
          />
        ) : null}
        {article ? (
          <article className="space-y-4">
            {article.status === 'DRAFT' ? (
              <div
                role="status"
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning"
              >
                <span>{tt('news.detail.draftPreview')}</span>
                <Link
                  to={`/admin/news/${article.slug}/edit`}
                  className="inline-flex min-h-6 items-center rounded font-medium underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 scroll-mt-20"
                >
                  {tt('admin.action.edit')}
                </Link>
              </div>
            ) : null}
            <h1 className="text-3xl font-bold tracking-tight text-neutral-900 wrap-anywhere">
              {article.title}
            </h1>
            <p className="text-sm text-neutral-600">
              {article.publishedAt ? (
                <time dateTime={article.publishedAt}>
                  {formatNewsDate(locale.locale, article.publishedAt)}
                </time>
              ) : (
                <span>{tt('admin.news.status.draft')}</span>
              )}
              {article.category ? (
                <>
                  <span aria-hidden> · </span>
                  <Link
                    to={`/news?category=${encodeURIComponent(article.category.slug)}`}
                    className={linkClass}
                  >
                    {article.category.name}
                  </Link>
                </>
              ) : null}
            </p>
            <p className="text-lg text-neutral-600 wrap-anywhere">{article.summary}</p>
            {article.coverUrl ? (
              <Artwork
                kind="series"
                src={article.coverUrl}
                slug={article.slug}
                name={article.title}
                decorative
                className="max-w-2xl rounded-lg"
              />
            ) : null}
            <MarkdownView
              body={article.body}
              variant="news"
              newTabLabel={tt('a11y.newTab')}
              className="max-w-3xl"
            />
            {article.sourceUrl ? (
              <p className="text-sm">
                <a
                  href={article.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-link inline-flex min-h-6 items-center rounded wrap-anywhere hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 scroll-mt-20"
                >
                  {tt('calendar.source')}
                  <span className="sr-only">{tt('a11y.newTab')}</span>
                </a>
              </p>
            ) : null}
          </article>
        ) : null}
      </div>
    </PageShell>
  );
});
