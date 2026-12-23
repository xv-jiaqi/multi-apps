import '../../lib/news-admin-copy';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { observer } from 'mobx-react-lite';
import { Link, useNavigate, useParams } from 'react-router';
import {
  ARTICLE_BODY_MAX,
  ARTICLE_SOURCE_URL_MAX,
  ARTICLE_SUMMARY_MAX,
  ARTICLE_TITLE_MAX,
  isHttpsLink,
  t,
  type ArticleStatusValue,
  type Locale,
} from '@repo/shared';
import {
  Button,
  Card,
  Input,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@repo/ui-web';
import { Breadcrumbs } from '../../components/breadcrumbs';
import { MarkdownView } from '../../components/markdown-view';
import { PageMeta } from '../../components/page-meta';
import { PageShell } from '../../components/page-shell';
import { AdminField } from '../../components/admin/admin-field';
import { AdminGate, useReportForbidden } from '../../components/admin/admin-gate';
import { AdminEmpty, AdminErrorBox } from '../../components/admin/admin-table';
import { isAccessRevoked, validateSlug } from '../../components/admin/catalog-utils';
import { ImageUrlField, imageUrlError } from '../../components/admin/image-url-field';
import {
  useRedirectOnSessionExpiry,
  useUnsavedChanges,
} from '../../components/admin/use-unsaved-changes';
import { queryFallback, useFocusOnRecovery } from '../../components/retry-button';
import { isNotFoundError } from '../../lib/news';
import { newsAdminCode, serverFieldErrors } from '../../lib/news-admin';
import { trpc } from '../../lib/trpc';
import { useStores } from '../../stores/root-store';

type Mode = 'create' | 'edit';

interface ArticleValues {
  title: string;
  slug: string;
  summary: string;
  categorySlug: string;
  coverUrl: string;
  body: string;
  sourceUrl: string;
  status: ArticleStatusValue;
}

const EMPTY: ArticleValues = {
  title: '',
  slug: '',
  summary: '',
  categorySlug: '',
  coverUrl: '',
  body: '',
  sourceUrl: '',
  status: 'DRAFT',
};

const FIELD_ORDER = [
  'title',
  'slug',
  'summary',
  'categorySlug',
  'coverUrl',
  'body',
  'sourceUrl',
  'status',
] as const;
type FieldName = (typeof FIELD_ORDER)[number];

const NONE = 'none';

const textareaClass =
  'flex w-full rounded-md border border-input hover:border-input-hover bg-card px-3 py-2 text-base text-neutral-900 shadow-sm placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card aria-invalid:border-danger-line sm:text-sm scroll-mt-20';

function field(locale: Locale, code: string): string {
  return t(locale, `error.field.${code}`);
}

/** Client checks mirror articleUpsertInput (CH-214 §0-4); copy only, never server text. */
export function articleFormErrors(
  values: ArticleValues,
  mode: Mode,
  locale: Locale,
): Partial<Record<FieldName, string>> {
  const next: Partial<Record<FieldName, string>> = {};
  const title = values.title.trim();
  if (!title) next.title = field(locale, 'title_required');
  else if (title.length > ARTICLE_TITLE_MAX) next.title = field(locale, 'title_too_long');
  if (mode === 'create') {
    const slugError = validateSlug(values.slug, locale);
    if (slugError) next.slug = slugError;
  }
  const summary = values.summary.trim();
  if (!summary) next.summary = field(locale, 'summary_required');
  else if (summary.length > ARTICLE_SUMMARY_MAX) next.summary = field(locale, 'summary_too_long');
  const coverError = imageUrlError(values.coverUrl, locale);
  if (coverError) next.coverUrl = coverError;
  const body = values.body.trim();
  if (!body) next.body = field(locale, 'body_required');
  else if (body.length > ARTICLE_BODY_MAX) next.body = field(locale, 'news_body_too_long');
  const source = values.sourceUrl.trim();
  if (source.length > ARTICLE_SOURCE_URL_MAX) next.sourceUrl = field(locale, 'source_url_too_long');
  else if (source && !isHttpsLink(source)) next.sourceUrl = field(locale, 'source_url');
  return next;
}

export const NewArticlePage = observer(function NewArticlePage() {
  return <ArticleFormPage mode="create" />;
});

export const EditArticlePage = observer(function EditArticlePage() {
  return <ArticleFormPage mode="edit" />;
});

const ArticleFormPage = observer(function ArticleFormPage({ mode }: { mode: Mode }) {
  const { locale } = useStores();
  const tt = (key: string) => t(locale.locale, key);
  const title = mode === 'create' ? tt('admin.news.new') : tt('admin.news.edit');
  useRedirectOnSessionExpiry();
  return (
    <PageShell>
      <PageMeta title={title} />
      <div className="space-y-6">
        <Breadcrumbs
          items={[
            { label: tt('breadcrumb.home'), to: '/' },
            { label: tt('nav.admin') },
            { label: tt('admin.news.title'), to: '/admin/news' },
            { label: title },
          ]}
        />
        <AdminGate>
          <ArticleFormBody mode={mode} />
        </AdminGate>
      </div>
    </PageShell>
  );
});

const ArticleFormBody = observer(function ArticleFormBody({ mode }: { mode: Mode }) {
  const { slug: routeSlug = '' } = useParams();
  const navigate = useNavigate();
  const { locale } = useStores();
  const tt = (key: string, vars?: Record<string, string | number>) => t(locale.locale, key, vars);
  const reportForbidden = useReportForbidden();
  const utils = trpc.useUtils();
  const existing = trpc.news.bySlug.useQuery(
    { slug: routeSlug },
    { enabled: mode === 'edit', retry: false },
  );
  const categoriesQuery = trpc.news.categories.list.useQuery();
  const create = trpc.admin.news.create.useMutation();
  const update = trpc.admin.news.update.useMutation();
  const [values, setValues] = useState<ArticleValues>(EMPTY);
  const [baseline, setBaseline] = useState<ArticleValues | null>(mode === 'create' ? EMPTY : null);
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [focusField, setFocusField] = useState<FieldName | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const saving = create.isPending || update.isPending;
  const editView = existing.data ? 'ready' : queryFallback(existing);
  const missing = mode === 'edit' && editView === 'error' && isNotFoundError(existing.error);
  const revoked = existing.isError && isAccessRevoked(existing.error);
  useFocusOnRecovery(editView, headingRef);

  useEffect(() => {
    if (revoked) reportForbidden();
  }, [revoked, reportForbidden]);

  useEffect(() => {
    if (mode !== 'edit' || !existing.data || baseline) return;
    const row = existing.data;
    const next: ArticleValues = {
      title: row.title,
      slug: row.slug,
      summary: row.summary,
      categorySlug: row.category?.slug ?? '',
      coverUrl: row.coverUrl ?? '',
      body: row.body,
      sourceUrl: row.sourceUrl ?? '',
      status: row.status,
    };
    setValues(next);
    setBaseline(next);
  }, [baseline, existing.data, mode]);

  // Focus after the preview closes, so a body error can reach the textarea.
  useEffect(() => {
    if (!focusField) return;
    const target =
      focusField === 'status'
        ? document.querySelector<HTMLElement>('input[name="news-form-status"]:checked')
        : document.getElementById(`news-${focusField}`);
    target?.focus();
    setFocusField(null);
  }, [focusField]);

  const dirty =
    baseline !== null &&
    (Object.keys(baseline) as Array<keyof ArticleValues>).some(
      (key) => baseline[key] !== values[key],
    );
  const unsaved = useUnsavedChanges(dirty);
  const set = (key: keyof ArticleValues) => (value: string) =>
    setValues((current) => ({ ...current, [key]: value }));

  const focusFirst = (next: Partial<Record<FieldName, string>>) => {
    const first = FIELD_ORDER.find((name) => next[name]);
    if (!first) return;
    if (first === 'body') setPreview(false);
    setFocusField(first);
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setFormError(null);
    const next = articleFormErrors(values, mode, locale.locale);
    setErrors(next);
    if (Object.keys(next).length > 0) {
      focusFirst(next);
      return;
    }
    const slug = mode === 'create' ? values.slug.trim() : routeSlug;
    const input = {
      slug,
      title: values.title.trim(),
      summary: values.summary.trim(),
      body: values.body.trim(),
      coverUrl: values.coverUrl.trim(),
      categorySlug: values.categorySlug,
      sourceUrl: values.sourceUrl.trim(),
      status: values.status,
    };
    try {
      if (mode === 'create') await create.mutateAsync(input);
      else await update.mutateAsync(input);
      void utils.admin.news.list.invalidate();
      void utils.admin.newsCategories.list.invalidate();
      void utils.news.invalidate();
      unsaved.allowLeave();
      navigate('/admin/news', { state: { notice: tt('admin.releases.saved') } });
    } catch (error) {
      if (isAccessRevoked(error)) {
        reportForbidden();
        return;
      }
      if (newsAdminCode(error) === 'SLUG_TAKEN') {
        const slugTaken = { slug: tt('admin.error.slugTaken') };
        setErrors(slugTaken);
        focusFirst(slugTaken);
        return;
      }
      const fields = serverFieldErrors(locale.locale, error, FIELD_ORDER, {
        body_too_long: 'news_body_too_long',
      });
      if (Object.keys(fields).length > 0) {
        setErrors(fields);
        focusFirst(fields);
        return;
      }
      if (newsAdminCode(error) === 'NEWS_CATEGORY_NOT_FOUND') void categoriesQuery.refetch();
      setFormError(tt('admin.saveFailed'));
    }
  };

  const pageTitle = mode === 'create' ? tt('admin.news.new') : tt('admin.news.edit');

  return (
    <>
      {unsaved.dialog}
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="text-3xl font-bold tracking-tight text-neutral-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        {pageTitle}
      </h1>
      {mode === 'edit' && missing ? (
        <AdminEmpty>{tt('admin.news.missing')}</AdminEmpty>
      ) : mode === 'edit' && editView === 'error' ? (
        revoked ? null : (
          <AdminErrorBox
            title={tt('news.detail.loadError')}
            onRetry={() => void existing.refetch()}
            retrying={existing.isFetching}
            retryLabel={tt('state.retry')}
            retryingLabel={tt('state.retrying')}
          />
        )
      ) : mode === 'edit' && (editView === 'loading' || !baseline) ? (
        <div
          aria-busy="true"
          className="max-w-2xl rounded-lg border border-neutral-200 bg-card p-6"
        >
          <div className="h-4 w-40 animate-pulse motion-reduce:animate-none rounded bg-neutral-200" />
        </div>
      ) : (
        <Card className="max-w-2xl p-6">
          <form className="space-y-5" noValidate onSubmit={(event) => void onSubmit(event)}>
            <AdminField
              id="news-title"
              label={tt('admin.field.title')}
              error={errors.title}
              count={values.title.length}
              max={ARTICLE_TITLE_MAX}
            >
              <Input
                value={values.title}
                autoComplete="off"
                className="scroll-mt-20"
                onChange={(event) => set('title')(event.target.value)}
              />
            </AdminField>
            <AdminField
              id="news-slug"
              label={tt('admin.field.slug')}
              hint={mode === 'edit' ? tt('admin.news.slugLocked') : tt('admin.field.slugHint')}
              error={errors.slug}
            >
              <Input
                value={mode === 'edit' ? routeSlug : values.slug}
                readOnly={mode === 'edit'}
                autoComplete="off"
                className="scroll-mt-20 font-mono"
                onChange={(event) => set('slug')(event.target.value)}
              />
            </AdminField>
            <AdminField
              id="news-summary"
              label={tt('admin.news.summary')}
              error={errors.summary}
              count={values.summary.length}
              max={ARTICLE_SUMMARY_MAX}
            >
              <textarea
                rows={3}
                value={values.summary}
                className={textareaClass}
                onChange={(event) => set('summary')(event.target.value)}
              />
            </AdminField>
            <div className="space-y-1">
              <label htmlFor="news-categorySlug" className="text-sm font-medium text-neutral-800">
                {tt('admin.news.category')}
              </label>
              <Select
                value={values.categorySlug || NONE}
                onValueChange={(value) => set('categorySlug')(value === NONE ? '' : value)}
              >
                <SelectTrigger
                  id="news-categorySlug"
                  size="sm"
                  className="w-full scroll-mt-20"
                  aria-invalid={errors.categorySlug ? true : undefined}
                  aria-describedby={errors.categorySlug ? 'news-categorySlug-error' : undefined}
                >
                  <span className="min-w-0 truncate">
                    <SelectValue />
                  </span>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>{tt('admin.news.categoryNone')}</SelectItem>
                  {(categoriesQuery.data ?? []).map((category) => (
                    <SelectItem key={category.slug} value={category.slug}>
                      {category.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.categorySlug ? (
                <p id="news-categorySlug-error" className="text-xs text-danger">
                  {errors.categorySlug}
                </p>
              ) : null}
            </div>
            <ImageUrlField
              id="news-coverUrl"
              label={tt('admin.field.coverUrl')}
              value={values.coverUrl}
              onChange={set('coverUrl')}
              onBlur={() => {
                const coverError = imageUrlError(values.coverUrl, locale.locale);
                setErrors((current) => ({ ...current, coverUrl: coverError ?? undefined }));
              }}
              error={errors.coverUrl}
              ratio="2:1"
              kind="cover"
              slug={mode === 'edit' ? routeSlug : values.slug}
            />
            <div className="space-y-2">
              {preview ? (
                <div className="space-y-1">
                  <p className="text-sm font-medium text-neutral-800">{tt('admin.news.body')}</p>
                  <div className="min-h-40 rounded-md border border-neutral-200 bg-card p-4">
                    <MarkdownView
                      body={values.body}
                      variant="news"
                      newTabLabel={tt('a11y.newTab')}
                    />
                  </div>
                </div>
              ) : (
                <AdminField
                  id="news-body"
                  label={tt('admin.news.body')}
                  error={errors.body}
                  count={values.body.length}
                  max={ARTICLE_BODY_MAX}
                >
                  <textarea
                    rows={16}
                    value={values.body}
                    className={`${textareaClass} font-mono`}
                    onChange={(event) => set('body')(event.target.value)}
                  />
                </AdminField>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-6 scroll-mt-20"
                aria-pressed={preview}
                onClick={() => setPreview((current) => !current)}
              >
                {preview ? tt('admin.news.write') : tt('admin.news.preview')}
              </Button>
            </div>
            <AdminField
              id="news-sourceUrl"
              label={tt('admin.news.sourceUrl')}
              hint={tt('admin.releases.sourceHint')}
              error={errors.sourceUrl}
            >
              <Input
                type="url"
                inputMode="url"
                autoComplete="off"
                value={values.sourceUrl}
                className="scroll-mt-20"
                onChange={(event) => set('sourceUrl')(event.target.value)}
              />
            </AdminField>
            <SegmentedControl
              legend={tt('admin.news.status')}
              name="news-form-status"
              value={values.status}
              onValueChange={(value) => {
                if (value === 'DRAFT' || value === 'PUBLISHED') set('status')(value);
              }}
              options={[
                { value: 'DRAFT', label: tt('admin.news.status.draft') },
                { value: 'PUBLISHED', label: tt('admin.news.status.published') },
              ]}
            />
            {formError ? (
              <p
                role="alert"
                className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger"
              >
                {formError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-end gap-3">
              <Button asChild variant="outline">
                <Link to="/admin/news" className="scroll-mt-20">
                  {tt('admin.cancel')}
                </Link>
              </Button>
              <Button
                type="submit"
                className="scroll-mt-20"
                aria-disabled={saving || undefined}
                aria-busy={saving || undefined}
              >
                {saving ? tt('admin.form.saving') : tt('admin.form.save')}
              </Button>
            </div>
          </form>
        </Card>
      )}
    </>
  );
});
