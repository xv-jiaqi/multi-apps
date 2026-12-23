import { useSyncExternalStore } from 'react';

/**
 * CH-265 §3: the "/" search shortcut is on unless localStorage holds "off".
 * A read error or any other value counts as on. The choice is read
 * synchronously on first render, so a closed shortcut never shows as open.
 */
export const SEARCH_SHORTCUT_KEY = 'cardhub:search-shortcut';

const listeners = new Set<() => void>();
// Used only while localStorage cannot be written or read (private mode).
let memoryValue: boolean | null = null;

function readStored(): boolean {
  if (memoryValue !== null) return memoryValue;
  try {
    return window.localStorage.getItem(SEARCH_SHORTCUT_KEY) !== 'off';
  } catch {
    return true;
  }
}

function emit() {
  listeners.forEach((listener) => listener());
}

export function isSearchShortcutEnabled(): boolean {
  return readStored();
}

export function setSearchShortcutEnabled(enabled: boolean) {
  try {
    if (enabled) window.localStorage.removeItem(SEARCH_SHORTCUT_KEY);
    else window.localStorage.setItem(SEARCH_SHORTCUT_KEY, 'off');
    memoryValue = null;
  } catch {
    memoryValue = enabled;
  }
  emit();
}

function onStorage(event: StorageEvent) {
  if (event.key !== null && event.key !== SEARCH_SHORTCUT_KEY) return;
  memoryValue = null;
  emit();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

export function useSearchShortcutEnabled(): boolean {
  return useSyncExternalStore(subscribe, readStored, () => true);
}
