import Taro from '@tarojs/taro';
import { rootStore } from '../stores/root-store';
import { trpc } from './trpc';

/**
 * CH-261 4-5: the miniapp asks auth.me once at launch. Until it succeeds, the
 * cached session may be out of date, so admin delete buttons stay hidden
 * (sessionRefreshed is false). After a failure, and only while auth.me has
 * not succeeded yet, coming back to the foreground or the network coming back
 * each asks once more. No polling and no other automatic retry.
 */
let inFlight = false;
let refreshedToken: string | null = null;
let failedSinceLastShow = false;
let failedSinceLastNetwork = false;
let watchingNetwork = false;

export async function refreshMiniappSession(): Promise<void> {
  const { session } = rootStore;
  const token = session.token;
  if (!token || refreshedToken === token || inFlight) return;
  inFlight = true;
  try {
    const me = await trpc.auth.me.query();
    // The account may have changed while the request was out.
    if (rootStore.session.token !== token) return;
    rootStore.session.signIn(token, {
      id: me.id,
      username: me.username,
      role: me.role,
      passwordChangeRecommended: me.passwordChangeRecommended,
      bannedAt: me.bannedAt,
    });
    rootStore.session.markSessionRefreshed();
    refreshedToken = token;
  } catch {
    // A failure of a request for a token that is no longer current says
    // nothing about the new token.
    if (rootStore.session.token === token) {
      failedSinceLastShow = true;
      failedSinceLastNetwork = true;
    }
  } finally {
    inFlight = false;
    // The token changed while this request was out (for example signing in on
    // the login page), so the new token still needs its own auth.me.
    const current = rootStore.session.token;
    if (current && current !== token && refreshedToken !== current) {
      void refreshMiniappSession();
    }
  }
}

/**
 * H5: Taro derives isConnected from navigator.connection, which can still say
 * "4g" while the browser is offline, so going offline arrives as
 * isConnected: true. navigator.onLine tells the two apart there. Mini-program
 * runtimes have no navigator.onLine and report isConnected correctly.
 */
function isOnline(result: { isConnected: boolean }): boolean {
  if (!result.isConnected) return false;
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

/**
 * After signing in on the login or register page: the login response carries no
 * bannedAt, so ask auth.me for the new token.
 */
export function refreshMiniappSessionAfterSignIn(): void {
  failedSinceLastShow = false;
  failedSinceLastNetwork = false;
  void refreshMiniappSession();
}

/** App useDidShow: retry once if auth.me failed since the last retry trigger. */
export function retryMiniappSessionOnShow(): void {
  if (!failedSinceLastShow) return;
  failedSinceLastShow = false;
  void refreshMiniappSession();
}

export function watchMiniappNetworkForSession(): void {
  if (watchingNetwork || typeof Taro.onNetworkStatusChange !== 'function') return;
  watchingNetwork = true;
  Taro.onNetworkStatusChange((result) => {
    if (!isOnline(result) || !failedSinceLastNetwork) return;
    failedSinceLastNetwork = false;
    void refreshMiniappSession();
  });
}

/** Test helper: forgets what earlier launches did. */
export function resetMiniappSessionRefreshForTests(): void {
  inFlight = false;
  refreshedToken = null;
  failedSinceLastShow = false;
  failedSinceLastNetwork = false;
}
