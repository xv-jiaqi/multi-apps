/**
 * CH-264: "/" opens search from whichever header entry is visible. The inline
 * box shows from lg to xl; the search icon shows below lg and from xl up.
 * The icon form jumps to /search and focuses that page's search box, and going
 * back from there returns focus to the entry (§4-4).
 */

export const SEARCH_ICON_ATTR = 'data-header-search-icon';
export const SEARCH_INLINE_ATTR = 'data-header-search-inline';
export const SEARCH_PAGE_INPUT_ATTR = 'data-search-page-input';

function isShown(element: Element | null): boolean {
  return element instanceof HTMLElement && element.getClientRects().length > 0;
}

export type SearchEntryKind = 'icon' | 'inline';

/**
 * Which entry is visible, judged by the rendered boxes (CH-264 §2-4). Where
 * nothing is laid out (unit tests without CSS), fall back to the breakpoints
 * the header classes use: inline from 1024 to 1279, icon otherwise.
 */
export function visibleSearchEntry(): SearchEntryKind {
  if (isShown(document.querySelector(`[${SEARCH_INLINE_ATTR}]`))) return 'inline';
  if (isShown(document.querySelector(`[${SEARCH_ICON_ATTR}]`))) return 'icon';
  if (typeof window.matchMedia !== 'function') return 'icon';
  const lg = window.matchMedia('(min-width: 1024px)').matches;
  const xl = window.matchMedia('(min-width: 1280px)').matches;
  return lg && !xl ? 'inline' : 'icon';
}

export function searchIconLink(): HTMLElement | null {
  const icon = document.querySelector(`[${SEARCH_ICON_ATTR}]`);
  return icon instanceof HTMLElement ? icon : null;
}

export function searchPageInput(): HTMLInputElement | null {
  const input = document.querySelector(`[${SEARCH_PAGE_INPUT_ATTR}]`);
  return input instanceof HTMLInputElement ? input : null;
}

/** Same editable check the inline "/" listeners use. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.contentEditable === 'true') return true;
  const editable = target.getAttribute('contenteditable');
  if (editable === '' || editable === 'true' || editable === 'plaintext-only') return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function hasOpenModal(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}

/** A plain "/" press that the shortcut may act on (CH-264 §3). */
export function isSlashShortcut(event: KeyboardEvent): boolean {
  if (event.key !== '/' || event.defaultPrevented) return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  if (event.isComposing || event.repeat) return false;
  if (isEditableTarget(event.target)) return false;
  if (hasOpenModal()) return false;
  return true;
}

// React StrictMode runs a layout effect twice for the same commit (dev). The
// location is therefore tracked per history entry key, so the second run does
// not see the first run's result as the previous location.
let tracked: { key: string; pathname: string; leftSearch: boolean } | null = null;

/**
 * Called by the header when the location changes. Returns whether this change
 * left /search by going back (CH-264 §4-4), whichever way /search was opened.
 */
export function noteLocation({
  key,
  pathname,
  pop,
}: {
  key: string;
  pathname: string;
  pop: boolean;
}): boolean {
  if (tracked?.key === key) return tracked.leftSearch;
  const leftSearch = pop && tracked?.pathname === '/search' && pathname !== '/search';
  tracked = { key, pathname, leftSearch };
  return leftSearch;
}

let pendingSearchFocus = false;

/** Set before navigating to /search with "/"; the page takes it once mounted. */
export function requestSearchPageFocus() {
  pendingSearchFocus = true;
}

export function takeSearchPageFocus(): boolean {
  const pending = pendingSearchFocus;
  pendingSearchFocus = false;
  return pending;
}
