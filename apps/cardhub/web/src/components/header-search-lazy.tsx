import { useEffect, useRef, useState, type ComponentType, type RefObject } from 'react';
import { Search } from 'lucide-react';
import { useNavigate } from 'react-router';
import { parseCardSearchQuery, t } from '@repo/shared';
import { useStores } from '../stores/root-store';
import { visibleSearchEntry } from '../lib/header-slash-shortcut';
import {
  isSearchShortcutEnabled,
  useSearchShortcutEnabled,
} from '../lib/search-shortcut-preference';

type Placement = 'inline' | 'drawer';

interface LoadedProps {
  placement: Placement;
  initialQuery?: string;
  autoFocusInput?: boolean;
}

type Loader = () => Promise<{ HeaderSearch: ComponentType<LoadedProps> }>;

const loadHeaderSearch: Loader = () => import('./header-search');

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.contentEditable === 'true') return true;
  const editable = target.getAttribute('contenteditable');
  if (editable === '' || editable === 'true' || editable === 'plaintext-only') return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * The header search before its chunk arrives, and for good when the chunk
 * cannot load. Same box as the Combobox input (same classes, icon and
 * placeholder), so swapping it for the real search moves nothing. Enter opens
 * the search page, which works without the chunk.
 */
function HeaderSearchStandIn({
  placement,
  query,
  onQueryChange,
  onActivate,
  onPointerStart,
  inputRef,
  shortcutEnabled,
}: {
  placement: Placement;
  shortcutEnabled: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  onActivate?: () => void;
  onPointerStart?: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const { locale } = useStores();
  const navigate = useNavigate();
  return (
    <form
      role="search"
      className="relative"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = query.trim();
        if (!trimmed || !parseCardSearchQuery(trimmed).ok) return;
        navigate('/search?q=' + encodeURIComponent(trimmed));
        onQueryChange('');
      }}
    >
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
        aria-hidden="true"
      />
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={false}
        aria-label={t(locale.locale, 'search.headerLabel')}
        aria-keyshortcuts={placement === 'inline' && shortcutEnabled ? '/' : undefined}
        placeholder={t(locale.locale, 'search.placeholder')}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onFocus={onActivate}
        onPointerDown={() => {
          onPointerStart?.();
          onActivate?.();
        }}
        className={
          'flex w-full items-center rounded-md border border-input bg-card text-neutral-900 shadow-sm placeholder:text-muted hover:border-input-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card sm:text-sm ' +
          (placement === 'drawer' ? 'h-10 text-base ' : 'h-8 text-sm ') +
          (placement === 'inline' ? '' : 'scroll-mt-24 ') +
          'pl-9 pr-9'
        }
      />
    </form>
  );
}

/**
 * Loads the header search (Combobox, popover and search hints) on first use:
 * focusing or pressing the field, or pressing "/" for the inline one. The
 * first paint only renders the stand-in input.
 *
 * The stand-in stays mounted, as the same DOM node, until the chunk has
 * loaded, and while a pointer press on it is still in progress. Replacing a
 * focused input between pointerdown and mousedown drops focus to <body>, and
 * the mousedown that follows lands on the wrapper and does not give it back.
 * If the chunk fails, the stand-in simply stays, so nothing is replaced.
 */
export function HeaderSearchLazy({
  placement,
  load = loadHeaderSearch,
}: {
  placement: Placement;
  load?: Loader;
}) {
  const [requested, setRequested] = useState(false);
  const [LoadedSearch, setLoadedSearch] = useState<ComponentType<LoadedProps> | null>(null);
  const [failed, setFailed] = useState(false);
  const [pressing, setPressing] = useState(false);
  const [query, setQuery] = useState('');
  // Whether the search field held focus when the user last used it. Focus is
  // only handed on when the swap left it on <body>, so it is never stolen.
  const wantsFocus = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const shortcutEnabled = useSearchShortcutEnabled();

  const activate = () => {
    if (requested) return;
    // Pointer down runs before focus lands, so the field counts as focused.
    wantsFocus.current = true;
    setRequested(true);
  };

  useEffect(() => {
    if (!requested) return;
    let cancelled = false;
    load().then(
      (module) => {
        if (!cancelled) setLoadedSearch(() => module.HeaderSearch);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [requested, load]);

  // A press ends on pointerup or pointercancel anywhere, including outside the field.
  useEffect(() => {
    if (!pressing) return;
    const end = () => setPressing(false);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [pressing]);

  // Remember whether the stand-in had focus, so a later swap can restore it
  // only if the user did not move elsewhere.
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      if (event.target === inputRef.current) wantsFocus.current = true;
      else if (event.target instanceof Element) wantsFocus.current = false;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  const showLoaded = LoadedSearch !== null && !pressing;

  useEffect(() => {
    if (placement !== 'inline' || requested) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // CH-265 §3 v1.1: read the switch first; when off, "/" does nothing.
      if (!isSearchShortcutEnabled()) return;
      if (event.key !== '/' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      if (event.isComposing || event.repeat) return;
      if (isEditableTarget(event.target)) return;
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      // CH-264 §2-4: only the visible entry answers "/"; at xl and up the
      // inline box is hidden and the icon entry handles it instead.
      if (visibleSearchEntry() !== 'inline') return;
      event.preventDefault();
      inputRef.current?.focus();
      wantsFocus.current = true;
      setRequested(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [placement, requested]);

  if (!showLoaded || LoadedSearch === null) {
    return (
      <HeaderSearchStandIn
        placement={placement}
        query={query}
        onQueryChange={setQuery}
        onActivate={failed ? undefined : activate}
        onPointerStart={() => setPressing(true)}
        inputRef={inputRef}
        shortcutEnabled={shortcutEnabled}
      />
    );
  }

  return (
    <LoadedSearch placement={placement} initialQuery={query} autoFocusInput={wantsFocus.current} />
  );
}
