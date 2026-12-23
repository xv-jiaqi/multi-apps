import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SEARCH_SHORTCUT_KEY,
  isSearchShortcutEnabled,
  setSearchShortcutEnabled,
} from './search-shortcut-preference';

beforeEach(() => {
  window.localStorage.clear();
  setSearchShortcutEnabled(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('CH-265 §3 stored preference', () => {
  it('is on when nothing is stored', () => {
    expect(isSearchShortcutEnabled()).toBe(true);
  });

  it('is off only for "off"', () => {
    window.localStorage.setItem(SEARCH_SHORTCUT_KEY, 'off');
    expect(isSearchShortcutEnabled()).toBe(false);
    for (const value of ['on', 'OFF', '', 'false']) {
      window.localStorage.setItem(SEARCH_SHORTCUT_KEY, value);
      expect(isSearchShortcutEnabled(), value).toBe(true);
    }
  });

  it('writes "off" when turned off and removes the key when turned on', () => {
    setSearchShortcutEnabled(false);
    expect(window.localStorage.getItem(SEARCH_SHORTCUT_KEY)).toBe('off');
    expect(isSearchShortcutEnabled()).toBe(false);
    setSearchShortcutEnabled(true);
    expect(window.localStorage.getItem(SEARCH_SHORTCUT_KEY)).toBeNull();
    expect(isSearchShortcutEnabled()).toBe(true);
  });

  it('is on when reading storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(isSearchShortcutEnabled()).toBe(true);
  });

  it('keeps the choice for this session when writing throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    setSearchShortcutEnabled(false);
    expect(isSearchShortcutEnabled()).toBe(false);
  });
});
