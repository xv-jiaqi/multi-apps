import { observer } from 'mobx-react-lite';
import {
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type RefObject,
} from 'react';
import {
  Link,
  UNSAFE_DataRouterContext,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SegmentedControl,
} from '@repo/ui-web';
import {
  LISTING_CONDITION_VALUES,
  LISTING_IMAGE_URL_MAX,
  LISTING_KIND_VALUES,
  LISTING_LANGUAGE_VALUES,
  TRADE_CURRENCY_VALUES,
  APP_ERROR_CODES,
  fieldErrorMessage,
  listingPublishInput,
  t,
  type ListingCondition,
  type ListingKind,
  type ListingLanguage,
  type TradeCurrency,
} from '@repo/shared';
import { PageShell } from '../components/page-shell';
import { Breadcrumbs } from '../components/breadcrumbs';
import { PageMeta } from '../components/page-meta';
import { useAppMutationError } from '../lib/app-mutation-error';
import { BannedNotice } from '../components/banned-notice';
import { useStores } from '../stores/root-store';
import { trpc } from '../lib/trpc';
import { CardPicker, type CardPickerItem } from '../components/card-picker';
import {
  queryFallback,
  RetryButton,
  useFocusOnRecovery,
  type QueryView,
} from '../components/retry-button';
import { CardThumb, isHttpsImageUrl } from '../components/card-thumb';
import { RarityBadge } from '../components/rarity-badge';

type FieldErrors = Partial<
  Record<'card' | 'condition' | 'language' | 'price' | 'currency' | 'imageUrls' | 'contact', string>
>;

function isKnownRarity(rarity: string | null): rarity is 'common' | 'rare' | 'epic' | 'legendary' {
  return rarity === 'common' || rarity === 'rare' || rarity === 'epic' || rarity === 'legendary';
}
function PublishImagePreview({ url, fallback }: { url: string; fallback: string }) {
  const [failed, setFailed] = useState(false);
  if (!isHttpsImageUrl(url) || failed) {
    const className =
      'flex size-full items-center justify-center px-2 text-xs text-link hover:underline';
    if (failed && isHttpsImageUrl(url)) {
      return (
        <a href={url} target="_blank" rel="noopener noreferrer" className={className}>
          {fallback}
        </a>
      );
    }
    return (
      <span className="flex size-full items-center justify-center px-2 text-xs text-link">
        {fallback}
      </span>
    );
  }
  return (
    <img
      ref={(img) => {
        if (img?.complete && img.naturalWidth === 0) setFailed(true);
      }}
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className="size-full object-cover"
      onError={() => setFailed(true)}
    />
  );
}

function toPickerItem(card: {
  slug: string;
  name: string;
  rarity: string | null;
  imageUrl: string | null;
  seriesSlug: string;
  seriesTitle: string;
  parallelName?: string | null;
  isParallel: boolean;
}): CardPickerItem {
  return {
    slug: card.slug,
    name: card.name,
    rarity: card.rarity,
    imageUrl: card.imageUrl,
    seriesSlug: card.seriesSlug,
    seriesTitle: card.seriesTitle,
    parallelName: card.parallelName,
    isParallel: card.isParallel,
  };
}

/** CH-259 10-3: a malformed or unknown slug is the user's address, not a service failure. */
function isCardNotFound(code: string | undefined) {
  return code === 'NOT_FOUND' || code === 'BAD_REQUEST';
}

/**
 * CH-259 10-8: after Retry succeeds the retry button is gone and focus falls to body, so move it to
 * Change. Keyed by history entry so a view change caused by navigation never counts as a recovery
 * (10-9).
 */
function PrefillRecoveryFocus({
  view,
  targetRef,
}: {
  view: QueryView;
  targetRef: RefObject<HTMLElement | null>;
}) {
  useFocusOnRecovery(view, targetRef);
  return null;
}

/**
 * Depends on react-router's UNSAFE_DataRouterContext (public export, UNSAFE_ prefix, resolved
 * 7.18.7) to read router.state.location and subscribe to address changes. After a react-router
 * upgrade, rerun the sentinel test 'never shows the previous entry under the new address while
 * the router transition is pending (CH-259 10-2)' in trade-publish.test.tsx: it fails when this
 * hook stops seeing the pending navigation.
 *
 * CH-259 10-2: the router commits a new location inside startTransition, so the address changes
 * before React renders the new entry and the previous card stays painted until that transition
 * commits. The router notifies its subscribers synchronously when the address changes; reading it
 * through useSyncExternalStore makes this page re-render synchronously (store updates never join a
 * transition), so it can stop showing the previous entry before the next paint.
 */
type PendingNavigation =
  | { kind: 'none' }
  | { kind: 'withCardSlug' | 'withoutCardSlug'; targetKey: string };

const NO_PENDING_NAVIGATION = '';

function useNavigationPending({
  pathname,
  key,
}: {
  pathname: string;
  key: string;
}): PendingNavigation {
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const subscribe = useCallback(
    (onChange: () => void) => (router ? router.subscribe(() => onChange()) : () => {}),
    [router],
  );
  // The snapshot is a string so that an unchanged pending navigation compares equal.
  const snapshot = useSyncExternalStore(subscribe, () => {
    const next = router?.state.location;
    if (next === undefined || next.pathname !== pathname || next.key === key) {
      return NO_PENDING_NAVIGATION;
    }
    const kind = new URLSearchParams(next.search).get('cardSlug')
      ? 'withCardSlug'
      : 'withoutCardSlug';
    return kind + ':' + next.key;
  });
  return useMemo((): PendingNavigation => {
    if (snapshot === NO_PENDING_NAVIGATION) return { kind: 'none' };
    const separator = snapshot.indexOf(':');
    const kind = snapshot.slice(0, separator);
    const targetKey = snapshot.slice(separator + 1);
    return kind === 'withCardSlug'
      ? { kind: 'withCardSlug', targetKey }
      : { kind: 'withoutCardSlug', targetKey };
  }, [snapshot]);
}

export const TradePublishPage = observer(function TradePublishPage() {
  const navigate = useNavigate();
  const { locale, session } = useStores();
  const [searchParams] = useSearchParams();
  const { key: locationKey, pathname } = useLocation();
  const pendingNavigation = useNavigationPending({ pathname, key: locationKey });
  const navigationPending = pendingNavigation.kind !== 'none';
  const presentError = useAppMutationError();
  const tt = (key: string, vars?: Record<string, string | number>) => t(locale.locale, key, vars);
  const [kind, setKind] = useState<ListingKind>('SELL');
  const [selectedCard, setSelectedCard] = useState<CardPickerItem | null>(null);
  const [changingCard, setChangingCard] = useState(true);
  const [entryKey, setEntryKey] = useState(locationKey);
  const [retryRequested, setRetryRequested] = useState(false);
  // CH-259 3-9: what the status region says after a card is picked by hand. The id remounts the
  // text, so picking the same card again is announced again.
  const [pickAnnouncement, setPickAnnouncement] = useState<{ id: number; text: string } | null>(
    null,
  );
  // The language the announcement was written in; a language switch empties the status (3-9).
  const [announcementLocale, setAnnouncementLocale] = useState(locale.locale);
  const [condition, setCondition] = useState<ListingCondition | undefined>();
  const [language, setLanguage] = useState<ListingLanguage | undefined>();
  const [variantNote, setVariantNote] = useState('');
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState<TradeCurrency>('CNY');
  const [imageUrlsRaw, setImageUrlsRaw] = useState('');
  const [contact, setContact] = useState('');
  const [note, setNote] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const cardInputRef = useRef<HTMLInputElement | null>(null);
  const changeButtonRef = useRef<HTMLButtonElement | null>(null);
  const focusChangeButtonRef = useRef(false);
  const prefillSettledRef = useRef(false);
  // CH-259 10-2: cards picked by hand, one per history entry (react-router restores an entry's
  // key on back and forward). Prefilled cards are never stored: they belong to the entry that
  // produced them.
  const pickedCardsRef = useRef(new Map<string, CardPickerItem>());
  const pickSourceRef = useRef<'keyboard' | 'pointer'>('keyboard');
  const conditionRef = useRef<HTMLButtonElement | null>(null);
  const languageRef = useRef<HTMLButtonElement | null>(null);
  const priceRef = useRef<HTMLInputElement | null>(null);
  const currencyRef = useRef<HTMLButtonElement | null>(null);
  const imageRef = useRef<HTMLTextAreaElement | null>(null);
  const contactRef = useRef<HTMLInputElement | null>(null);
  const prefillSlug = searchParams.get('cardSlug') ?? '';
  const prefillQuery = trpc.cards.bySlug.useQuery(
    { slug: prefillSlug },
    { enabled: prefillSlug.length > 0, retry: false },
  );

  // CH-259 10-2: what the page shows depends on the current address only. Clearing during render
  // means the previous entry's card is never committed, let alone painted. Text fields stay.
  if (entryKey !== locationKey) {
    const pickedCard = pickedCardsRef.current.get(locationKey) ?? null;
    setEntryKey(locationKey);
    setRetryRequested(false);
    setPickAnnouncement(null);
    setSelectedCard(pickedCard);
    setChangingCard(pickedCard === null);
    if (pickedCard) setFieldErrors((errors) => ({ ...errors, card: undefined }));
  }

  // A language switch clears the pick status without announcing anything, so it never keeps text
  // in a language other than <html lang>. The next pick announces in the new language.
  if (announcementLocale !== locale.locale) {
    setAnnouncementLocale(locale.locale);
    setPickAnnouncement(null);
  }

  // Each history entry settles its prefill once, including an entry reached again by back or
  // forward (react-router restores that entry's original key, so the key alone cannot tell visits apart).
  // An entry with a hand-picked card is already settled, so a cached prefill cannot replace it.
  useLayoutEffect(() => {
    prefillSettledRef.current = pickedCardsRef.current.has(locationKey);
  }, [locationKey]);

  useLayoutEffect(() => {
    const prefill = prefillQuery.data;
    if (!prefill || prefillSettledRef.current) return;
    prefillSettledRef.current = true;
    setSelectedCard(toPickerItem(prefill));
    setChangingCard(false);
    setFieldErrors((errors) => ({ ...errors, card: undefined }));
  }, [prefillQuery.data, locationKey]);

  const prefillView = queryFallback(prefillQuery);
  const prefillErrorCode = prefillQuery.error?.data?.code;
  // A failed first load that is refetching has no error object; only a Retry the user asked for
  // keeps the 500 bar, any other refetch (for example returning to a cached failure) shows the skeleton.
  const prefillFailure: 'notFound' | 'loadFailed' | null =
    navigationPending || selectedCard || prefillView !== 'error'
      ? null
      : prefillQuery.error
        ? isCardNotFound(prefillErrorCode)
          ? 'notFound'
          : 'loadFailed'
        : retryRequested
          ? 'loadFailed'
          : null;
  // After a successful Retry the card appears one commit after the data does, so hold the view at
  // 'error' until the card is on screen; otherwise the focus target does not exist yet. Only a Retry
  // the user asked for can recover, so loading and navigation never move focus (10-9).
  const recoveryView: QueryView = !retryRequested
    ? 'ready'
    : prefillView === 'ready' && prefillQuery.data && !selectedCard
      ? 'error'
      : prefillView;
  // While the next entry is still in the router's transition, show the skeleton instead of the
  // previous entry's card or error (10-2, 259-17).
  // An entry without cardSlug has nothing to load, so it shows the empty search box instead.
  // When the target entry has a hand-picked card, that card is drawn straight away (10-2).
  const pendingCard =
    pendingNavigation.kind === 'none'
      ? null
      : (pickedCardsRef.current.get(pendingNavigation.targetKey) ?? null);
  const shownCard = navigationPending ? pendingCard : selectedCard;
  const prefillLoading =
    (pendingNavigation.kind === 'withCardSlug' && !pendingCard) ||
    (!navigationPending && !selectedCard && prefillFailure === null && prefillView !== 'ready');

  useEffect(() => {
    const button = changeButtonRef.current;
    if (!focusChangeButtonRef.current || !button) return;
    focusChangeButtonRef.current = false;
    if (pickSourceRef.current === 'pointer') button.dataset.pointer = '';
    button.focus();
  }, [selectedCard, changingCard]);

  const utils = trpc.useUtils();
  const mutation = trpc.listings.publish.useMutation({
    onSuccess() {
      void utils.listings.list.invalidate();
      void utils.listings.byCard.invalidate();
      navigate('/trade', { replace: true });
    },
    onError(err) {
      const message = presentError(err, {
        [APP_ERROR_CODES.TOO_MANY_REQUESTS]: tt('trade.publish.rateLimited'),
      });
      if (message) setFormError(message);
    },
  });

  if (!session.isAuthenticated) {
    return (
      <PageShell>
        <PageMeta title={tt('trade.publish.title')} />
        <div className="mx-auto max-w-md space-y-4">
          <Breadcrumbs
            items={[
              { label: tt('breadcrumb.home'), to: '/' },
              { label: tt('trade.list.title'), to: '/trade' },
              { label: tt('trade.publish.title') },
            ]}
          />
          <h1 className="font-semibold tracking-tight text-2xl">{tt('trade.publish.title')}</h1>
          <p className="rounded-lg border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-600">
            <Link to="/login" state={{ from: '/trade/new' }} className="text-link hover:underline">
              {tt('trade.list.loginToPublish')}
            </Link>
          </p>
        </div>
      </PageShell>
    );
  }

  const imageUrls = imageUrlsRaw
    .split('\n')
    .map((value) => value.trim())
    .filter(Boolean);
  const imageError =
    imageUrls.length > 4
      ? tt('trade.publish.error.tooManyImages')
      : imageUrls.some((url) => url.length > LISTING_IMAGE_URL_MAX)
        ? tt('trade.publish.error.imageTooLong')
        : imageUrls.some((url) => !url.toLowerCase().startsWith('https://'))
          ? tt('trade.publish.error.imageUrl')
          : undefined;

  function focusFirstError(errors: FieldErrors) {
    if (errors.card) cardInputRef.current?.focus();
    else if (errors.condition) conditionRef.current?.focus();
    else if (errors.language) languageRef.current?.focus();
    else if (errors.price) priceRef.current?.focus();
    else if (errors.currency) currencyRef.current?.focus();
    else if (errors.imageUrls) imageRef.current?.focus();
    else if (errors.contact) contactRef.current?.focus();
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    // While the router's transition is pending, the page shows a skeleton and selectedCard may still
    // be the previous entry's card, so a submit must not publish it. Nothing is shown or changed.
    if (navigationPending) return;
    const errors: FieldErrors = {};
    if (!selectedCard) errors.card = tt('trade.publish.error.cardRequired');
    if (price.trim() && !Number.isFinite(Number(price.trim())))
      errors.price = tt('trade.publish.error.price');
    if (imageError) errors.imageUrls = imageError;
    if (contact.trim().length < 2 || contact.trim().length > 200)
      errors.contact = tt('trade.publish.error.contact');
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      focusFirstError(errors);
      return;
    }
    const parsed = listingPublishInput.safeParse({
      cardSlug: selectedCard!.slug,
      kind,
      price: price.trim() ? price.trim() : undefined,
      currency,
      imageUrls,
      contact: contact.trim(),
      note: note.trim() ? note.trim() : undefined,
      condition,
      language,
      variantNote: variantNote.trim() ? variantNote.trim() : undefined,
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const mapped: FieldErrors = {};
      if (issue?.path[0] === 'imageUrls') {
        mapped.imageUrls =
          issue.code === 'too_big'
            ? issue.path.length === 1
              ? tt('trade.publish.error.tooManyImages')
              : tt('trade.publish.error.imageTooLong')
            : fieldErrorMessage(locale.locale, issue.message);
      } else if (issue?.path[0] === 'price') {
        mapped.price =
          issue.code === 'too_big'
            ? tt('trade.publish.error.priceTooLong')
            : tt('trade.publish.error.price');
      } else if (
        issue?.path[0] === 'condition' ||
        issue?.path[0] === 'language' ||
        issue?.path[0] === 'currency'
      ) {
        mapped[issue.path[0]] = fieldErrorMessage(locale.locale, issue.message);
      } else if (issue?.path[0] === 'contact') mapped.contact = tt('trade.publish.error.contact');
      else mapped.card = tt('trade.publish.error.cardRequired');
      setFieldErrors(mapped);
      focusFirstError(mapped);
      return;
    }
    setFieldErrors({});
    mutation.mutate(parsed.data);
  };

  return (
    <PageShell>
      <PageMeta title={tt('trade.publish.title')} />
      <div className="mx-auto max-w-2xl space-y-6">
        <Breadcrumbs
          items={[
            { label: tt('breadcrumb.home'), to: '/' },
            { label: tt('trade.list.title'), to: '/trade' },
            { label: tt('trade.publish.title') },
          ]}
        />
        <Card className="border-card/60 bg-card/80 backdrop-blur">
          <CardHeader>
            <h1 className="font-semibold leading-none tracking-tight text-2xl">
              {tt('trade.publish.title')}
            </h1>
            <p className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-xs text-warning">
              {tt('trade.publish.disclaimer')}
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            {session.isBanned ? (
              <>
                <BannedNotice>{tt('ban.cannotTrade')}</BannedNotice>
                <Link
                  to="/trade"
                  className="inline-flex min-h-6 items-center text-sm text-link hover:underline"
                >
                  {tt('ban.backToTrade')}
                </Link>
              </>
            ) : (
              <form onSubmit={onSubmit} noValidate className="space-y-4">
                {/* CH-259 11-5: the radios are clipped to 1px, so give them the scroll margin the
                    sticky header needs when focus scrolls them into view. Page scope only (11-6). */}
                <SegmentedControl
                  className="**:scroll-mt-24"
                  legend={tt('trade.publish.kind')}
                  name="publish-kind"
                  value={kind}
                  onValueChange={(value) => setKind(value as ListingKind)}
                  options={LISTING_KIND_VALUES.map((value) => ({
                    value,
                    label: tt(
                      value === 'SELL' ? 'trade.publish.kindSell' : 'trade.publish.kindBuy',
                    ),
                  }))}
                />
                <div className="space-y-1">
                  <label
                    id="trade-card-label"
                    htmlFor="trade-card"
                    className="text-xs font-medium text-neutral-600"
                  >
                    {tt('trade.publish.card')}
                  </label>
                  {prefillLoading ? (
                    <div
                      aria-busy="true"
                      className="flex items-center gap-3 rounded-md border border-neutral-300 bg-card p-3"
                    >
                      <span role="status" className="sr-only">
                        {tt('state.loading')}
                      </span>
                      <div className="aspect-[63/88] w-16 animate-pulse motion-reduce:animate-none rounded-sm bg-neutral-200" />
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="h-4 w-1/2 rounded bg-neutral-200" />
                        <div className="h-3 w-2/3 rounded bg-neutral-200" />
                      </div>
                    </div>
                  ) : shownCard && (navigationPending || !changingCard) ? (
                    <div
                      className="flex items-center gap-3 rounded-md border border-neutral-300 bg-card p-3"
                      role="group"
                      aria-labelledby="trade-card-label"
                    >
                      <CardThumb src={shownCard.imageUrl} slug={shownCard.slug} width="w-16" />
                      <div className="min-w-0 flex-1">
                        <p id="trade-card-selected" className="truncate font-semibold">
                          {shownCard.name}
                        </p>
                        <p className="truncate text-xs text-neutral-600">{shownCard.seriesTitle}</p>
                        {isKnownRarity(shownCard.rarity) ? (
                          <RarityBadge rarity={shownCard.rarity} locale={locale.locale} />
                        ) : null}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        ref={changeButtonRef}
                        aria-describedby="trade-card-selected"
                        className="scroll-mt-24 data-pointer:focus-visible:ring-0 data-pointer:focus-visible:ring-offset-0"
                        onKeyDown={(event) => {
                          delete event.currentTarget.dataset.pointer;
                        }}
                        onBlur={(event) => {
                          delete event.currentTarget.dataset.pointer;
                        }}
                        onClick={() => {
                          if (navigationPending) return;
                          pickedCardsRef.current.delete(locationKey);
                          setPickAnnouncement(null);
                          setChangingCard(true);
                          setSelectedCard(null);
                          window.requestAnimationFrame(() => cardInputRef.current?.focus());
                        }}
                      >
                        {tt('trade.publish.cardChange')}
                      </Button>
                    </div>
                  ) : (
                    <div
                      onPointerDownCapture={() => {
                        pickSourceRef.current = 'pointer';
                      }}
                      onKeyDownCapture={() => {
                        pickSourceRef.current = 'keyboard';
                      }}
                    >
                      <CardPicker
                        locale={locale.locale}
                        value={shownCard}
                        onValueChange={(card) => {
                          setSelectedCard(card);
                          setChangingCard(false);
                          if (!card) {
                            pickedCardsRef.current.delete(locationKey);
                            setPickAnnouncement(null);
                          }
                          if (card) {
                            setPickAnnouncement((previous) => ({
                              id: (previous?.id ?? 0) + 1,
                              text: tt('trade.publish.cardSelected', { name: card.name }),
                            }));
                            // CH-259 10-6: a card chosen by hand settles this entry; a late
                            // prefill result must not replace it.
                            pickedCardsRef.current.set(locationKey, card);
                            prefillSettledRef.current = true;
                            focusChangeButtonRef.current = true;
                            setFieldErrors((errors) => ({ ...errors, card: undefined }));
                          }
                        }}
                        id="trade-card"
                        ariaInvalid={Boolean(fieldErrors.card)}
                        ariaDescribedBy={
                          [
                            prefillFailure === 'notFound' ? 'trade-card-prefill-error' : null,
                            fieldErrors.card ? 'trade-card-error' : null,
                          ]
                            .filter((id) => id !== null)
                            .join(' ') || undefined
                        }
                        inputRef={cardInputRef}
                      />
                    </div>
                  )}
                  {prefillFailure === 'notFound' ? (
                    <p id="trade-card-prefill-error" role="alert" className="text-xs text-danger">
                      {tt('trade.publish.cardNotFound')}
                    </p>
                  ) : null}
                  {prefillFailure === 'loadFailed' ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger">
                      <span key={prefillQuery.errorUpdateCount} role="alert">
                        {tt('trade.publish.cardLoadFailed')}
                      </span>
                      <RetryButton
                        variant="inline"
                        retrying={prefillQuery.isFetching}
                        label={tt('state.retry')}
                        retryingLabel={tt('state.retrying')}
                        onRetry={() => {
                          setRetryRequested(true);
                          void prefillQuery.refetch();
                        }}
                      />
                    </div>
                  ) : null}
                  <PrefillRecoveryFocus
                    key={locationKey}
                    view={recoveryView}
                    targetRef={changeButtonRef}
                  />
                  {fieldErrors.card ? (
                    <p id="trade-card-error" className="text-xs text-danger">
                      {fieldErrors.card}
                    </p>
                  ) : null}
                  <p role="status" className="sr-only">
                    {pickAnnouncement && !navigationPending ? (
                      <span key={pickAnnouncement.id}>{pickAnnouncement.text}</span>
                    ) : null}
                  </p>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <SelectField
                    ref={conditionRef}
                    label={tt('trade.condition.label')}
                    invalid={Boolean(fieldErrors.condition)}
                    error={fieldErrors.condition}
                    errorId="trade-condition-error"
                    value={condition ?? 'none'}
                    onValueChange={(value) =>
                      setCondition(value === 'none' ? undefined : (value as ListingCondition))
                    }
                    options={[
                      { value: 'none', label: tt('trade.publish.notSpecified') },
                      ...LISTING_CONDITION_VALUES.map((value) => ({
                        value,
                        label: tt(`trade.condition.${value}`),
                      })),
                    ]}
                  />
                  <SelectField
                    ref={languageRef}
                    label={tt('trade.language.label')}
                    invalid={Boolean(fieldErrors.language)}
                    error={fieldErrors.language}
                    errorId="trade-language-error"
                    value={language ?? 'none'}
                    onValueChange={(value) =>
                      setLanguage(value === 'none' ? undefined : (value as ListingLanguage))
                    }
                    options={[
                      { value: 'none', label: tt('trade.publish.notSpecified') },
                      ...LISTING_LANGUAGE_VALUES.map((value) => ({
                        value,
                        label: tt(`trade.language.${value}`),
                      })),
                    ]}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="trade-variant-note">
                    <span className="text-xs font-medium text-neutral-600">
                      {tt('trade.publish.variantNote')}
                    </span>
                  </label>
                  <Input
                    id="trade-variant-note"
                    value={variantNote}
                    onChange={(event) => setVariantNote(event.target.value)}
                    maxLength={40}
                    placeholder={tt('trade.publish.variantNotePlaceholder')}
                    aria-describedby="trade-variant-note-count"
                  />
                  <span
                    id="trade-variant-note-count"
                    className="block text-right text-xs text-muted"
                    aria-live="off"
                  >
                    {variantNote.length}/40
                  </span>
                </div>
                <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
                  <div className="space-y-1">
                    <label htmlFor="trade-price">
                      <span className="text-xs font-medium text-neutral-600">
                        {tt('trade.publish.price')}
                      </span>
                    </label>
                    <Input
                      id="trade-price"
                      ref={priceRef}
                      inputMode="decimal"
                      value={price}
                      aria-invalid={Boolean(fieldErrors.price)}
                      aria-describedby={fieldErrors.price ? 'trade-price-error' : undefined}
                      onChange={(event) => setPrice(event.target.value)}
                    />
                    {fieldErrors.price ? (
                      <p id="trade-price-error" className="text-xs text-danger">
                        {fieldErrors.price}
                      </p>
                    ) : null}
                  </div>
                  <SelectField
                    ref={currencyRef}
                    label={tt('trade.publish.currency')}
                    invalid={Boolean(fieldErrors.currency)}
                    error={fieldErrors.currency}
                    errorId="trade-currency-error"
                    value={currency}
                    onValueChange={(value) => setCurrency(value as TradeCurrency)}
                    options={TRADE_CURRENCY_VALUES.map((value) => ({ value, label: value }))}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="trade-image-urls">
                    <span className="text-xs font-medium text-neutral-600">
                      {tt('trade.publish.imageUrls')}
                    </span>
                  </label>
                  <textarea
                    id="trade-image-urls"
                    ref={imageRef}
                    value={imageUrlsRaw}
                    onChange={(event) => setImageUrlsRaw(event.target.value)}
                    rows={3}
                    placeholder={'https://...\nhttps://...'}
                    aria-invalid={Boolean(fieldErrors.imageUrls || imageError)}
                    aria-describedby="trade-images-hint trade-images-error"
                    className="w-full resize-y rounded-md border border-input hover:border-input-hover bg-card px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card aria-invalid:border-danger-line"
                  />
                  <p id="trade-images-hint" className="text-xs text-muted">
                    {tt('trade.publish.imageUrlsHint')}
                  </p>
                  {fieldErrors.imageUrls || imageError ? (
                    <p id="trade-images-error" className="text-xs text-danger">
                      {fieldErrors.imageUrls ?? imageError}
                    </p>
                  ) : null}
                  {imageUrls.length > 0 ? (
                    <div>
                      <p className="mb-2 text-xs font-medium text-neutral-600">
                        {tt('trade.publish.imagePreview')}
                      </p>
                      <ul className="flex flex-wrap gap-2">
                        {imageUrls.slice(0, 4).map((url, index) => (
                          <li
                            key={`${url}-${index}`}
                            className="size-16 overflow-hidden rounded-md bg-neutral-100 ring-1 ring-black/5"
                          >
                            <PublishImagePreview
                              url={url}
                              fallback={tt('trade.list.photoFallback', { index: index + 1 })}
                            />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
                <div className="space-y-1">
                  <label htmlFor="trade-contact">
                    <span className="text-xs font-medium text-neutral-600">
                      {tt('trade.publish.contact')}
                    </span>
                  </label>
                  <Input
                    id="trade-contact"
                    ref={contactRef}
                    value={contact}
                    onChange={(event) => setContact(event.target.value)}
                    aria-invalid={Boolean(fieldErrors.contact)}
                    aria-describedby={fieldErrors.contact ? 'trade-contact-error' : undefined}
                  />
                  {fieldErrors.contact ? (
                    <p id="trade-contact-error" className="text-xs text-danger">
                      {fieldErrors.contact}
                    </p>
                  ) : null}
                </div>
                <div className="space-y-1">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-neutral-600">
                      {tt('trade.publish.note')}
                    </span>
                    <textarea
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                      rows={3}
                      maxLength={500}
                      aria-describedby="trade-note-hint"
                      className="w-full resize-y rounded-md border border-input hover:border-input-hover bg-card px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card aria-invalid:border-danger-line"
                    />
                  </label>
                  <p id="trade-note-hint" className="text-xs text-muted">
                    {tt('trade.publish.noteHint')}
                  </p>
                </div>
                {formError ? (
                  <p
                    role="alert"
                    className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
                  >
                    {formError}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center justify-end gap-3">
                  <Button asChild variant="outline">
                    <Link to="/trade">{tt('trade.publish.cancel')}</Link>
                  </Button>
                  <Button type="submit" disabled={mutation.isPending}>
                    {mutation.isPending
                      ? tt('trade.publish.submitting')
                      : tt('trade.publish.submit')}
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
});

export const SelectField = forwardRef<
  HTMLButtonElement,
  {
    label: string;
    value: string;
    onValueChange: (value: string) => void;
    options: Array<{ value: string; label: string }>;
    invalid?: boolean;
    error?: string;
    errorId?: string;
  }
>(function SelectField({ label, value, onValueChange, options, invalid, error, errorId }, ref) {
  return (
    <div className="space-y-1">
      <label className="block space-y-1">
        <span className="text-xs font-medium text-neutral-600">{label}</span>
        <Select value={value} onValueChange={onValueChange}>
          <SelectTrigger
            ref={ref}
            aria-invalid={invalid || undefined}
            aria-describedby={error ? errorId : undefined}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </label>
      {error ? (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
});
