import { discardAllForumDrafts } from './forum-draft';
import { clearNotificationCache } from './notification-cache';
import { clearActiveQueryClient } from './trpc';
import { SESSION_KEY, rootStore } from '../stores/root-store';

/**
 * Keeps this tab's session in step with the other tabs (item 39).
 * - Another tab signs out (or clears storage): drop this tab's session and
 *   cached queries, including auth.me.
 * - Another tab signs in with another token: take over that session, drop the
 *   cached queries of the previous account, and mark the session unchecked so
 *   admin entries stay hidden until AuthBootstrap's auth.me for the new token
 *   returns (its query key is a digest of the token, #379).
 * The `storage` event only fires in other tabs, not the one that wrote.
 */
export function listenForCrossTabSessionChanges(): () => void {
  if (typeof window === 'undefined') return () => {};

  const syncWithStorage = (removed: boolean) => {
    if (rootStore.session.syncFromStorage(removed) === 'same') return;
    clearNotificationCache();
    discardAllForumDrafts();
    clearActiveQueryClient();
  };

  const onStorage = (event: StorageEvent) => {
    // `key` is null when another tab called localStorage.clear().
    if (event.key !== null && event.key !== SESSION_KEY) return;
    if (event.storageArea && event.storageArea !== window.localStorage) return;
    syncWithStorage(event.newValue === null);
  };

  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
