import { observer } from 'mobx-react-lite';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  CARD_BODY_MAX,
  CARD_SERIES_LIST_PAGE_SIZE_MAX,
  fieldErrorMessage,
  PARALLEL_NAME_MAX,
  PRINT_RUN_MAX,
  t,
  type Rarity,
} from '@repo/shared';
import { Button, Card, Input } from '@repo/ui-web';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@repo/ui-web';
import { Breadcrumbs } from '../../components/breadcrumbs';
import { PageMeta } from '../../components/page-meta';
import { PageShell } from '../../components/page-shell';
import { RARITY_LABELS } from '../../components/rarity-badge';
import { AdminField } from '../../components/admin/admin-field';
import { AdminGate, useReportForbidden } from '../../components/admin/admin-gate';
import { AdminEmpty, AdminErrorBox } from '../../components/admin/admin-table';
import { queryFallback, useFocusOnRecovery } from '../../components/retry-button';
import { AttributesEditor } from '../../components/admin/attributes-editor';
import { ImageUrlField, imageUrlError } from '../../components/admin/image-url-field';
import type { ImageUploadHandle } from '../../components/image-upload-field';
import {
  attributeSnapshots,
  sameAttributeRows,
  useRedirectOnSessionExpiry,
  useUnsavedChanges,
  type AttributeSnapshot,
} from '../../components/admin/use-unsaved-changes';
import {
  applyValidationFeedback,
  attributesToRows,
  isAccessRevoked,
  validateAttributeRows,
  validateOptionalText,
  validateRequiredText,
  validateSlug,
  type AdminCardItem,
  type AdminSeriesItem,
  type AttributeRow,
} from '../../components/admin/catalog-utils';
import { trpc } from '../../lib/trpc';
import { useStores } from '../../stores/root-store';

const RARITIES = ['common', 'rare', 'epic', 'legendary'] as const;
/** Later base-card pages stay complete, with only a few requests in flight. */
const BASE_CARD_FETCH_CONCURRENCY = 3;

function parsePrintRun(text: string): { value: number | null; error?: string } {
  const trimmed = text.trim();
  if (!trimmed) return { value: null };
  if (!/^-?\d+$/.test(trimmed)) return { value: null, error: 'invalid_type' };
  const value = Number(trimmed);
  if (value < 1) return { value: null, error: 'print_run_min' };
  if (value > PRINT_RUN_MAX) return { value: null, error: 'too_big' };
  return { value };
}

export const NewCardPage = observer(function NewCardPage() {
  return <CardForm mode="create" />;
});

export const EditCardPage = observer(function EditCardPage() {
  return <CardForm mode="edit" />;
});

const CardForm = observer(function CardForm({ mode }: { mode: 'create' | 'edit' }) {
  const { locale } = useStores();
  const tt = (key: string) => t(locale.locale, key);
  const title = mode === 'create' ? tt('admin.cards.new') : tt('admin.cards.edit');
  useRedirectOnSessionExpiry();
  return (
    <PageShell>
      <PageMeta title={title} />
      <div className="space-y-6">
        <AdminGate>
          <CardFormBody mode={mode} />
        </AdminGate>
      </div>
    </PageShell>
  );
});

interface CardBaseline {
  seriesSlug: string;
  slug: string;
  name: string;
  rarity: Rarity;
  description: string;
  body: string;
  imageUrl: string;
  attributes: AttributeSnapshot[];
  subsetSlug: string;
  cardNumber: string;
  parallelOfSlug: string;
  parallelName: string;
  printRunText: string;
}

const CardFormBody = observer(function CardFormBody({ mode }: { mode: 'create' | 'edit' }) {
  const params = useParams();
  const routeSlug = params.slug ?? '';
  const navigate = useNavigate();
  const { locale } = useStores();
  const tt = (key: string, vars?: Record<string, string | number>) => t(locale.locale, key, vars);
  const reportForbidden = useReportForbidden();
  const utils = trpc.useUtils();
  const seriesQuery = trpc.admin.series.list.useQuery();
  const cardQuery = trpc.admin.cards.get.useQuery(
    { slug: routeSlug },
    { enabled: mode === 'edit' && Boolean(routeSlug) },
  );
  const create = trpc.admin.cards.create.useMutation();
  const update = trpc.admin.cards.update.useMutation();
  const seriesItems = (seriesQuery.data?.items ?? []) as AdminSeriesItem[];
  const card = cardQuery.data as AdminCardItem | undefined;
  const [seriesSlug, setSeriesSlug] = useState(mode === 'create' ? routeSlug : '');
  const [slugValue, setSlugValue] = useState('');
  const [name, setName] = useState('');
  const [rarity, setRarity] = useState<Rarity>('common');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [subsetSlug, setSubsetSlug] = useState('');
  const [cardNumber, setCardNumber] = useState('');
  const [parallelOfSlug, setParallelOfSlug] = useState('');
  const [parallelName, setParallelName] = useState('');
  const [printRunText, setPrintRunText] = useState('');
  const [parallelCleared, setParallelCleared] = useState(false);
  const subsetsQuery = trpc.admin.subsets.list.useQuery(
    { seriesSlug },
    { enabled: Boolean(seriesSlug) },
  );
  const baseCardsQuery = trpc.cards.listBySeries.useQuery(
    {
      seriesSlug,
      includeParallels: false,
      page: 1,
      pageSize: CARD_SERIES_LIST_PAGE_SIZE_MAX,
      sort: 'number',
    },
    { enabled: Boolean(seriesSlug) },
  );
  const [extraBaseCards, setExtraBaseCards] = useState<
    Array<{ slug: string; name: string; cardNumber: string | null; isParallel: boolean }>
  >([]);
  const [extraBaseError, setExtraBaseError] = useState(false);
  const [extraBaseLoading, setExtraBaseLoading] = useState(false);
  const [baseOpen, setBaseOpen] = useState(false);
  const listBaseCards = useRef<
    | {
        fetch: (input: {
          seriesSlug: string;
          includeParallels: false;
          page: number;
          pageSize: number;
          sort: 'number';
        }) => Promise<{
          items: Array<{
            slug: string;
            name: string;
            cardNumber: string | null;
            isParallel: boolean;
          }>;
        }>;
      }
    | undefined
  >(undefined);
  listBaseCards.current = utils.cards?.listBySeries as typeof listBaseCards.current;
  const listedPages =
    baseCardsQuery.data == null
      ? 0
      : Math.ceil(
          baseCardsQuery.data.total /
            (baseCardsQuery.data.pageSize > 0
              ? baseCardsQuery.data.pageSize
              : CARD_SERIES_LIST_PAGE_SIZE_MAX),
        );
  useEffect(() => {
    setBaseOpen(false);
  }, [seriesSlug]);
  useEffect(() => {
    if (!seriesSlug || listedPages <= 1) {
      setExtraBaseCards((current) => (current.length === 0 ? current : []));
      setExtraBaseError(false);
      setExtraBaseLoading(false);
      return;
    }
    let cancelled = false;
    setExtraBaseLoading(true);
    setExtraBaseError(false);
    const pageSize = CARD_SERIES_LIST_PAGE_SIZE_MAX;
    void (async () => {
      try {
        const fetchPage = listBaseCards.current?.fetch;
        if (!fetchPage) throw new Error('missing list');
        const pages: number[] = [];
        for (let page = 2; page <= listedPages; page += 1) pages.push(page);
        const chunks: Array<
          Array<{
            slug: string;
            name: string;
            cardNumber: string | null;
            isParallel: boolean;
          }>
        > = [];
        let cursor = 0;
        const worker = async () => {
          while (cursor < pages.length) {
            const index = cursor;
            const page = pages[index];
            cursor += 1;
            if (page == null) return;
            const next = await fetchPage({
              seriesSlug,
              includeParallels: false,
              page,
              pageSize,
              sort: 'number',
            });
            chunks[index] = next.items;
          }
        };
        const workers = Math.min(BASE_CARD_FETCH_CONCURRENCY, pages.length);
        await Promise.all(Array.from({ length: workers }, () => worker()));
        if (!cancelled) setExtraBaseCards(chunks.flat());
      } catch {
        if (!cancelled) {
          setExtraBaseCards([]);
          setExtraBaseError(true);
        }
      } finally {
        if (!cancelled) setExtraBaseLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [listedPages, seriesSlug]);
  const [rows, setRows] = useState<AttributeRow[]>([]);
  const [attrErrors, setAttrErrors] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(mode === 'create');
  const [baseline, setBaseline] = useState<CardBaseline | null>(
    mode === 'create'
      ? {
          seriesSlug: routeSlug,
          slug: '',
          name: '',
          rarity: 'common',
          description: '',
          body: '',
          imageUrl: '',
          attributes: [],
          subsetSlug: '',
          cardNumber: '',
          parallelOfSlug: '',
          parallelName: '',
          printRunText: '',
        }
      : null,
  );
  const titleRef = useRef<HTMLHeadingElement>(null);
  const slugRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<ImageUploadHandle | null>(null);
  const saving = create.isPending || update.isPending;
  const revoked =
    (seriesQuery.isError && isAccessRevoked(seriesQuery.error)) ||
    (cardQuery.isError && isAccessRevoked(cardQuery.error));

  useEffect(() => {
    if (revoked) reportForbidden();
  }, [revoked, reportForbidden]);

  useEffect(() => {
    if (mode !== 'edit' || !card || hydrated) return;
    const nextRows = attributesToRows(card.attributes ?? {});
    const next = {
      seriesSlug: card.seriesSlug,
      slug: card.slug,
      name: card.name,
      rarity: card.rarity,
      description: card.description ?? '',
      body: card.body ?? '',
      imageUrl: card.imageUrl ?? '',
      attributes: attributeSnapshots(nextRows),
      subsetSlug: card.subsetSlug ?? '',
      cardNumber: card.cardNumber ?? '',
      parallelOfSlug: card.parallelOfSlug ?? '',
      parallelName: card.parallelName ?? '',
      printRunText: card.printRun == null ? '' : String(card.printRun),
    };
    setSeriesSlug(next.seriesSlug);
    setSlugValue(next.slug);
    setName(next.name);
    setRarity(next.rarity);
    setDescription(next.description);
    setBody(next.body);
    setImageUrl(next.imageUrl);
    setSubsetSlug(next.subsetSlug);
    setCardNumber(next.cardNumber);
    setParallelOfSlug(next.parallelOfSlug);
    setParallelName(next.parallelName);
    setPrintRunText(next.printRunText);
    setRows(nextRows);
    setBaseline(next);
    setHydrated(true);
  }, [card, hydrated, mode]);

  const dirty =
    baseline !== null &&
    (seriesSlug !== baseline.seriesSlug ||
      slugValue !== baseline.slug ||
      name !== baseline.name ||
      rarity !== baseline.rarity ||
      description !== baseline.description ||
      body !== baseline.body ||
      imageUrl !== baseline.imageUrl ||
      subsetSlug !== baseline.subsetSlug ||
      cardNumber !== baseline.cardNumber ||
      parallelOfSlug !== baseline.parallelOfSlug ||
      parallelName !== baseline.parallelName ||
      printRunText !== baseline.printRunText ||
      !sameAttributeRows(attributeSnapshots(rows), baseline.attributes));
  const unsaved = useUnsavedChanges(dirty);

  const pageTitle = mode === 'create' ? tt('admin.cards.new') : tt('admin.cards.edit');
  const selfSlug = mode === 'edit' ? routeSlug : slugValue.trim();
  const baseLocked = (card?.parallelChildrenCount ?? 0) > 0;
  const baseError = baseCardsQuery.isError || extraBaseError;
  const baseLoading =
    !baseError &&
    (baseCardsQuery.isLoading ||
      extraBaseLoading ||
      (baseCardsQuery.isFetching && !baseCardsQuery.data));
  const baseOptions = [...(baseCardsQuery.data?.items ?? []), ...extraBaseCards].filter(
    (item) => !item.isParallel && item.slug !== selfSlug,
  );
  const seriesForCrumb =
    seriesItems.find((item) => item.slug === (mode === 'edit' ? card?.seriesSlug : routeSlug)) ??
    null;
  const formView = queryFallback(seriesQuery, ...(mode === 'edit' ? [cardQuery] : []));
  useFocusOnRecovery(formView, titleRef);
  const missingSeries = mode === 'create' && !seriesQuery.isLoading && !seriesForCrumb;
  const missingCard = mode === 'edit' && !cardQuery.isLoading && !cardQuery.isError && !card;

  const focusField = (key: string) => {
    if (key === 'slug') slugRef.current?.focus();
    if (key === 'name') nameRef.current?.focus();
    if (key === 'description') descriptionRef.current?.focus();
    if (key === 'body') bodyRef.current?.focus();
    if (key === 'imageUrl') imageRef.current?.focus();
    if (key === 'cardNumber') document.getElementById('card-number')?.focus();
    if (key === 'parallelOfSlug') document.getElementById('card-parallel-of')?.focus();
    if (key === 'parallelName') document.getElementById('card-parallel-name')?.focus();
    if (key === 'printRun') document.getElementById('card-print-run')?.focus();
    if (key === 'subsetSlug') document.getElementById('card-subset')?.focus();
    if (key === 'series') {
      document.getElementById('card-series')?.focus();
    }
    if (key === 'attributes') {
      const row = rows.find((item) => attrErrors[item.id]);
      if (row) {
        document.querySelector<HTMLInputElement>(`[data-attr-key="${row.id}"]`)?.focus();
      }
    }
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (uploadRef.current?.blockSubmitWhileUploading()) return;
    setFormError(null);
    const next: Record<string, string> = {};
    if (!seriesSlug) next.series = tt('admin.error.required');
    if (mode === 'create') {
      const slugError = validateSlug(slugValue, locale.locale);
      if (slugError) next.slug = slugError;
    }
    const nameError = validateRequiredText(name, 120, locale.locale);
    if (nameError) next.name = nameError;
    const descriptionError = validateOptionalText(description, 5000, locale.locale);
    if (descriptionError) next.description = descriptionError;
    // Same rule as the API (#233): trimmed length, at most CARD_BODY_MAX.
    if (body.trim().length > CARD_BODY_MAX) {
      next.body = fieldErrorMessage(locale.locale, 'card_body_too_long');
    }
    const imageError = imageUrlError(imageUrl, locale.locale);
    if (imageError) next.imageUrl = imageError;
    if (cardNumber.trim().length > 20) next.cardNumber = tt('error.field.too_big');
    const currentSlug = mode === 'create' ? slugValue.trim() : routeSlug;
    if (parallelOfSlug && parallelOfSlug === currentSlug) {
      next.parallelOfSlug = fieldErrorMessage(locale.locale, 'parallel_self');
    }
    if (parallelOfSlug && parallelName.trim().length === 0) {
      next.parallelName = fieldErrorMessage(locale.locale, 'parallel_name_required');
    } else if (parallelOfSlug && parallelName.trim().length > PARALLEL_NAME_MAX) {
      next.parallelName = fieldErrorMessage(locale.locale, 'too_big');
    }
    const printRun = parsePrintRun(printRunText);
    if (printRun.error === 'print_run_min') {
      next.printRun = tt('admin.parallel.printRunMin');
    } else if (printRun.error) {
      next.printRun = fieldErrorMessage(locale.locale, printRun.error);
    }
    const attributes = validateAttributeRows(rows, locale.locale);
    setErrors(next);
    setAttrErrors(attributes.ok ? {} : attributes.errors);
    if (Object.keys(next).length > 0) {
      const order = [
        'series',
        'slug',
        'subsetSlug',
        'cardNumber',
        'parallelOfSlug',
        'parallelName',
        'printRun',
        'name',
        'description',
        'body',
        'imageUrl',
      ];
      const first = order.find((key) => next[key]);
      if (first) focusField(first);
      return;
    }
    if (!attributes.ok) {
      const row = rows.find((item) => attributes.errors[item.id]);
      document.querySelector<HTMLInputElement>(`[data-attr-key="${row?.id}"]`)?.focus();
      return;
    }
    const previousSeriesSlug = mode === 'edit' ? card?.seriesSlug : undefined;
    const input = {
      slug: mode === 'create' ? slugValue.trim() : routeSlug,
      name: name.trim(),
      description: description.trim() || undefined,
      // Empty clears the stored body; the API stores empty-after-trim as null.
      body: body.trim() ? body : mode === 'edit' ? null : undefined,
      rarity,
      imageUrl: imageUrl.trim() || undefined,
      attributes: attributes.attributes,
      seriesSlug,
      subsetSlug,
      cardNumber: cardNumber.trim(),
      parallelOfSlug,
      parallelName: parallelOfSlug
        ? parallelName.trim()
        : card && !card.parallelOfSlug
          ? (card.parallelName ?? undefined)
          : '',
      printRun: printRun.value,
    };
    try {
      if (mode === 'create') {
        await create.mutateAsync(input);
      } else {
        await update.mutateAsync(input);
      }
      void utils.admin.series.list.invalidate();
      void utils.series.bySlug.invalidate({ slug: seriesSlug });
      if (previousSeriesSlug && previousSeriesSlug !== seriesSlug) {
        void utils.series.bySlug.invalidate({ slug: previousSeriesSlug });
      }
      void utils.admin.cards.get.invalidate({ slug: input.slug });
      unsaved.allowLeave();
      navigate(`/admin/catalog/series/${seriesSlug}`, {
        state: {
          notice:
            mode === 'create' ? tt('admin.cards.created', { name: input.name }) : tt('admin.saved'),
        },
      });
    } catch (error) {
      if (isAccessRevoked(error)) {
        reportForbidden();
        return;
      }
      const code = (error as { data?: { adminCatalogError?: { code?: string } } }).data
        ?.adminCatalogError?.code;
      if (code === 'SLUG_TAKEN') {
        setErrors({ slug: tt('admin.error.slugTaken') });
        slugRef.current?.focus();
        return;
      }
      if (code === 'SERIES_NOT_FOUND') {
        setErrors({ series: tt('admin.error.seriesNotFound') });
        focusField('series');
        return;
      }
      if (code === 'INVALID_RARITY') {
        setErrors({ rarity: tt('admin.error.rarity') });
        return;
      }
      const feedback = applyValidationFeedback(locale.locale, error, 'admin.saveFailed', [
        'series',
        'slug',
        'subsetSlug',
        'cardNumber',
        'parallelOfSlug',
        'parallelName',
        'printRun',
        'name',
        'description',
        'body',
        'imageUrl',
        'rarity',
        'attributes',
      ]);
      const attributeMessage = feedback.fields.attributes;
      const fieldErrors = { ...feedback.fields };
      delete fieldErrors.attributes;
      if (Object.keys(fieldErrors).length > 0 || attributeMessage) {
        setErrors({
          ...fieldErrors,
          ...(attributeMessage ? { attributes: attributeMessage } : {}),
        });
        const order = [
          'series',
          'slug',
          'subsetSlug',
          'cardNumber',
          'parallelOfSlug',
          'parallelName',
          'printRun',
          'name',
          'description',
          'body',
          'imageUrl',
          'rarity',
        ];
        const first = order.find((key) => fieldErrors[key]);
        if (first) focusField(first);
        else document.getElementById('card-attributes')?.focus();
      }
      setFormError(feedback.message);
    }
  };

  return (
    <>
      {unsaved.dialog}
      <Breadcrumbs
        items={[
          { label: tt('breadcrumb.home'), to: '/' },
          { label: tt('nav.admin') },
          { label: tt('nav.catalog'), to: '/admin/catalog' },
          ...(seriesForCrumb
            ? [
                {
                  label: seriesForCrumb.title,
                  to: `/admin/catalog/series/${seriesForCrumb.slug}`,
                },
              ]
            : []),
          { label: mode === 'edit' && card ? card.name : pageTitle },
        ]}
      />
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <h1
          ref={titleRef}
          tabIndex={-1}
          className="text-2xl font-bold tracking-tight text-neutral-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {mode === 'edit' && card ? card.name : pageTitle}
        </h1>
      </header>
      {formView === 'error' ? (
        revoked ? null : (
          <AdminErrorBox
            title={tt('state.error')}
            onRetry={() => {
              void seriesQuery.refetch();
              if (mode === 'edit') void cardQuery.refetch();
            }}
            retrying={seriesQuery.isFetching || cardQuery.isFetching}
            retryLabel={tt('state.retry')}
            retryingLabel={tt('state.retrying')}
          />
        )
      ) : formView === 'loading' ? (
        <div role="status" className="max-w-2xl rounded-lg border border-neutral-200 bg-card p-6">
          <div className="h-4 w-40 animate-pulse motion-reduce:animate-none rounded bg-neutral-200" />
        </div>
      ) : missingSeries || missingCard ? (
        <AdminEmpty>{tt('state.notFound')}</AdminEmpty>
      ) : (
        <Card className="max-w-2xl p-6">
          <form className="space-y-5" noValidate onSubmit={(event) => void onSubmit(event)}>
            <div className="space-y-1">
              <label htmlFor="card-series" className="text-sm font-medium text-neutral-800">
                {tt('admin.field.series')}
              </label>
              <Select
                value={seriesSlug}
                onValueChange={(value) => {
                  if (value !== seriesSlug && parallelOfSlug) {
                    setParallelOfSlug('');
                    setParallelName('');
                    setParallelCleared(true);
                  }
                  setSeriesSlug(value);
                }}
              >
                <SelectTrigger id="card-series" aria-invalid={errors.series ? true : undefined}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {seriesItems.map((item) => (
                    <SelectItem key={item.slug} value={item.slug}>
                      {item.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.series ? <p className="text-xs text-danger">{errors.series}</p> : null}
            </div>
            {mode === 'create' ? (
              <AdminField
                id="card-slug"
                label={tt('admin.field.slug')}
                hint={tt('admin.field.slugHint')}
                error={errors.slug}
              >
                <Input
                  ref={slugRef}
                  value={slugValue}
                  autoComplete="off"
                  className="font-mono"
                  onChange={(event) => setSlugValue(event.target.value)}
                  onBlur={() => {
                    const slugError = validateSlug(slugValue, locale.locale);
                    setErrors((current) => ({ ...current, slug: slugError ?? '' }));
                  }}
                />
              </AdminField>
            ) : (
              <div className="space-y-1">
                <p className="text-sm font-medium text-neutral-800">{tt('admin.field.slug')}</p>
                <p className="font-mono text-sm text-neutral-900">{routeSlug}</p>
                <p className="text-xs text-neutral-600">{tt('admin.field.slugLocked')}</p>
              </div>
            )}
            <div className="space-y-1">
              <label htmlFor="card-subset" className="text-sm font-medium text-neutral-800">
                {tt('admin.field.subset')}
              </label>
              <Select
                value={subsetSlug || 'none'}
                onValueChange={(value) => setSubsetSlug(value === 'none' ? '' : value)}
              >
                <SelectTrigger
                  id="card-subset"
                  size="sm"
                  className="w-full"
                  aria-invalid={errors.subsetSlug ? true : undefined}
                  aria-describedby={errors.subsetSlug ? 'card-subset-error' : undefined}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{tt('admin.field.subsetNone')}</SelectItem>
                  {(subsetsQuery.data?.items ?? []).map((subset) => (
                    <SelectItem key={subset.slug} value={subset.slug}>
                      {subset.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.subsetSlug ? (
                <p id="card-subset-error" className="text-xs text-danger">
                  {errors.subsetSlug}
                </p>
              ) : null}
            </div>
            <AdminField
              id="card-number"
              label={tt('admin.field.cardNumber')}
              hint={tt('admin.field.cardNumberHint')}
              error={errors.cardNumber}
              count={cardNumber.length}
              max={20}
            >
              <Input
                value={cardNumber}
                autoComplete="off"
                className="font-mono"
                maxLength={20}
                onChange={(event) => setCardNumber(event.target.value)}
              />
            </AdminField>
            <fieldset className="space-y-3 rounded-lg border border-neutral-200 p-3">
              <legend className="px-1 text-sm font-medium text-neutral-800">
                {tt('admin.parallel.legend')}
              </legend>
              <div className="space-y-1">
                <label htmlFor="card-parallel-of" className="text-sm font-medium text-neutral-800">
                  {tt('admin.field.parallelOf')}
                </label>
                {baseError ? (
                  <p className="text-xs text-danger" role="alert">
                    {tt('state.error')}
                  </p>
                ) : baseLoading ? (
                  <p className="text-xs text-neutral-600" role="status">
                    {tt('state.loading')}
                  </p>
                ) : (
                  <Select
                    value={parallelOfSlug || 'none'}
                    open={baseLocked ? false : baseOpen}
                    onOpenChange={(next) => {
                      if (baseLocked) return;
                      setBaseOpen(next);
                    }}
                    onValueChange={(value) => {
                      if (baseLocked) return;
                      setParallelCleared(false);
                      setParallelOfSlug(value === 'none' ? '' : value);
                    }}
                  >
                    <SelectTrigger
                      id="card-parallel-of"
                      size="sm"
                      className="w-full"
                      aria-disabled={baseLocked || undefined}
                      aria-invalid={errors.parallelOfSlug ? true : undefined}
                      aria-describedby={
                        [
                          baseLocked ? 'card-parallel-of-lock' : null,
                          parallelCleared ? 'card-parallel-of-cleared' : null,
                          errors.parallelOfSlug ? 'card-parallel-of-error' : null,
                        ]
                          .filter(Boolean)
                          .join(' ') || undefined
                      }
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{tt('admin.field.parallelNone')}</SelectItem>
                      {baseOptions.map((item) => (
                        <SelectItem key={item.slug} value={item.slug}>
                          {`${item.cardNumber ? `${item.cardNumber} ` : ''}${item.name}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {baseLocked ? (
                  <p id="card-parallel-of-lock" className="text-xs text-neutral-600">
                    {tt('admin.parallel.locked', {
                      count: card?.parallelChildrenCount ?? 0,
                      n: card?.parallelChildrenCount ?? 0,
                    })}
                  </p>
                ) : null}
                {parallelCleared ? (
                  <p
                    id="card-parallel-of-cleared"
                    role="status"
                    className="text-xs text-neutral-600"
                  >
                    {tt('admin.parallel.cleared')}
                  </p>
                ) : null}
                {errors.parallelOfSlug ? (
                  <p id="card-parallel-of-error" className="text-xs text-danger">
                    {errors.parallelOfSlug}
                  </p>
                ) : null}
              </div>
              {parallelOfSlug ? (
                <AdminField
                  id="card-parallel-name"
                  label={tt('admin.field.parallelName')}
                  hint={tt('admin.field.parallelNameHint')}
                  error={errors.parallelName}
                >
                  <Input
                    value={parallelName}
                    maxLength={PARALLEL_NAME_MAX}
                    autoComplete="off"
                    onChange={(event) => setParallelName(event.target.value)}
                  />
                </AdminField>
              ) : null}
              <AdminField
                id="card-print-run"
                label={tt('admin.field.printRun')}
                hint={tt('admin.field.printRunHint')}
                error={errors.printRun}
              >
                <Input
                  value={printRunText}
                  inputMode="numeric"
                  autoComplete="off"
                  onChange={(event) => setPrintRunText(event.target.value)}
                />
              </AdminField>
            </fieldset>
            <AdminField
              id="card-name"
              label={tt('admin.field.name')}
              error={errors.name}
              count={name.length}
              max={120}
            >
              <Input ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} />
            </AdminField>
            <div className="space-y-1">
              <label htmlFor="card-rarity" className="text-sm font-medium text-neutral-800">
                {tt('admin.field.rarity')}
              </label>
              <Select value={rarity} onValueChange={(value) => setRarity(value as Rarity)}>
                <SelectTrigger id="card-rarity" aria-invalid={errors.rarity ? true : undefined}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RARITIES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {RARITY_LABELS[value][locale.locale]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.rarity ? <p className="text-xs text-danger">{errors.rarity}</p> : null}
            </div>
            <AdminField
              id="card-description"
              label={tt('admin.field.description')}
              error={errors.description}
              count={description.length}
              max={5000}
            >
              <textarea
                ref={descriptionRef}
                rows={4}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                className="flex w-full rounded-md border border-input hover:border-input-hover bg-card px-3 py-2 text-base text-neutral-900 shadow-sm placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card aria-invalid:border-danger-line sm:text-sm"
              />
            </AdminField>
            <AdminField
              id="card-body"
              label={tt('admin.card.body')}
              error={errors.body}
              count={body.trim().length}
              max={CARD_BODY_MAX}
            >
              <textarea
                ref={bodyRef}
                rows={8}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                className="flex w-full rounded-md border border-input hover:border-input-hover bg-card px-3 py-2 font-mono text-base text-neutral-900 shadow-sm placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card aria-invalid:border-danger-line sm:text-sm"
              />
            </AdminField>
            <ImageUrlField
              id="card-image"
              upload={{ purpose: 'card', handleRef: uploadRef }}
              label={tt('admin.field.imageUrl')}
              value={imageUrl}
              onChange={setImageUrl}
              onBlur={() => {
                const imageError = imageUrlError(imageUrl, locale.locale);
                setErrors((current) => ({ ...current, imageUrl: imageError ?? '' }));
              }}
              error={errors.imageUrl || undefined}
              ratio="63:88"
              kind="card"
              slug={mode === 'create' ? slugValue : routeSlug}
              inputRef={imageRef}
            />
            <AttributesEditor
              rows={rows}
              onChange={setRows}
              errors={attrErrors}
              formError={errors.attributes}
            />
            {formError ? (
              <p
                role="alert"
                className="whitespace-pre-line rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger"
              >
                {formError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-end gap-3">
              <Button asChild variant="outline">
                <Link
                  to={`/admin/catalog/series/${mode === 'edit' ? (card?.seriesSlug ?? seriesSlug) : routeSlug}`}
                >
                  {tt('admin.cancel')}
                </Link>
              </Button>
              <Button type="submit" disabled={saving} aria-busy={saving || undefined}>
                {saving
                  ? tt('admin.form.saving')
                  : mode === 'create'
                    ? tt('admin.form.create')
                    : tt('admin.form.save')}
              </Button>
            </div>
          </form>
        </Card>
      )}
    </>
  );
});
