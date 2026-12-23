import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from 'react';
import { Search } from 'lucide-react';
import { useNavigate } from 'react-router';
import { parseCardSearchQuery, t } from '@repo/shared';
import { useStores } from '../stores/root-store';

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
  inputRef,
}: {
  placement: Placement;
  query: string;
  onQueryChange: (value: string) => void;
  onActivate?: () => void;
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
        aria-keyshortcuts={placement === 'inline' ? '/' : undefined}
        placeholder={t(locale.locale, 'search.placeholder')}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onFocus={onActivate}
        onPointerDown={onActivate}
        className={
          'flex w-full items-center rounded-md border border-input bg-card text-neutral-900 shadow-sm placeholder:text-muted hover:border-input-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card sm:text-sm ' +
          (placement === 'drawer' ? 'h-10 text-base ' : 'h-8 text-sm ') +
          'scroll-mt-24 pl-9 pr-9'
        }
      />
    </form>
  );
}

class LoadFailureBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * Loads the header search (Combobox, popover and search hints) on first use:
 * focusing or pressing the field, or pressing "/" for the inline one. The
 * first paint only renders the stand-in input.
 */
export function HeaderSearchLazy({
  placement,
  load = loadHeaderSearch,
}: {
  placement: Placement;
  load?: Loader;
}) {
  const [requested, setRequested] = useState(false);
  const [query, setQuery] = useState('');
  // Whether the stand-in held focus when the user activated it. Focus is only
  // handed on when the swap left it on <body>, so it is never stolen.
  const wantsFocus = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [LazySearch] = useState(() =>
    lazy(() => load().then((m) => ({ default: m.HeaderSearch }))),
  );

  // Swapping the stand-in for the loading stand-in or the fallback creates a
  // new input; keep the focus the user had on the old one.
  useLayoutEffect(() => {
    const node = inputRef.current;
    const active = document.activeElement;
    // Only take focus back when the swap dropped it on <body>.
    if (!requested || !wantsFocus.current || !node || (active !== null && active !== document.body))
      return;
    node.focus();
  });

  const activate = () => {
    if (requested) return;
    // Pointer down runs before focus lands, so the field counts as focused.
    wantsFocus.current = true;
    setRequested(true);
  };

  useEffect(() => {
    if (placement !== 'inline' || requested) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      if (isEditableTarget(event.target)) return;
      if (!window.matchMedia('(min-width: 1024px)').matches) return;
      event.preventDefault();
      inputRef.current?.focus();
      wantsFocus.current = true;
      setRequested(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [placement, requested]);

  const standIn = (interactive: boolean) => (
    <HeaderSearchStandIn
      placement={placement}
      query={query}
      onQueryChange={setQuery}
      onActivate={interactive ? activate : undefined}
      inputRef={inputRef}
    />
  );

  if (!requested) return standIn(true);

  return (
    <LoadFailureBoundary fallback={standIn(false)}>
      <Suspense fallback={standIn(true)}>
        <LazySearch
          placement={placement}
          initialQuery={query}
          autoFocusInput={wantsFocus.current}
        />
      </Suspense>
    </LoadFailureBoundary>
  );
}
