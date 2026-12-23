import { makeAutoObservable } from 'mobx';

export interface SessionUser {
  id: string;
  username: string;
  role?: string;
  passwordChangeRecommended?: boolean;
  /** ISO timestamp while the account is banned. Absent or null means not banned. */
  bannedAt?: string | null;
}

/**
 * Pluggable storage abstraction so the same store works in browser
 * (window.localStorage), Tauri (window.localStorage shim) and miniapp
 * (Taro.getStorageSync). Pass `null` when there is no persistent storage
 * available — the store will run in memory only.
 */
export interface SessionStorageDriver {
  get(): { token: string; user: SessionUser } | null;
  set(value: { token: string; user: SessionUser }): void;
  clear(): void;
}

export class SessionStore {
  token: string | null = null;
  user: SessionUser | null = null;
  /**
   * Whether auth.me has returned successfully for the signed-in account since
   * this page loaded (CH-218 §9-7). Never persisted: a reload starts from the
   * cached session, whose bannedAt may be out of date.
   */
  sessionRefreshed = false;

  constructor(private readonly driver?: SessionStorageDriver | null) {
    makeAutoObservable<this, 'driver'>(this, { driver: false });
    if (driver) {
      const cached = driver.get();
      if (cached) {
        this.token = cached.token;
        this.user = cached.user;
      }
    }
  }

  get isAuthenticated(): boolean {
    return this.token !== null && this.user !== null;
  }

  get isAdmin(): boolean {
    return this.user?.role === 'admin';
  }

  /**
   * Same rule as the API isActiveAdmin: the admin role and bannedAt exactly
   * null. A session without bannedAt (written by an older version, or by a
   * response that omitted it) is not an active admin.
   */
  get isActiveAdmin(): boolean {
    return this.user?.role === 'admin' && this.user.bannedAt === null;
  }

  get isBanned(): boolean {
    return typeof this.user?.bannedAt === 'string' && this.user.bannedAt.length > 0;
  }

  /** Records that auth.me returned the current account's fresh session. */
  markSessionRefreshed(): void {
    this.sessionRefreshed = true;
  }

  signIn(token: string, user: SessionUser): void {
    // Another account signing in has not been checked by auth.me yet.
    if (this.user !== null && user.id !== this.user.id) this.sessionRefreshed = false;
    this.token = token;
    this.user = user;
    this.driver?.set({ token, user });
  }

  /**
   * Re-reads the stored session after another tab changed it (item 39).
   * Returns 'signedOut' when storage holds no session, 'changed' when the
   * stored token differs from this tab's (then auth.me must run again), and
   * 'same' otherwise.
   */
  syncFromStorage(removed = false): 'signedOut' | 'changed' | 'same' {
    const cached = removed ? null : (this.driver?.get() ?? null);
    if (!cached) {
      if (!this.isAuthenticated) return 'same';
      this.signOut();
      return 'signedOut';
    }
    if (cached.token === this.token) return 'same';
    this.signIn(cached.token, cached.user);
    this.sessionRefreshed = false;
    return 'changed';
  }

  signOut(): void {
    this.token = null;
    this.user = null;
    this.sessionRefreshed = false;
    this.driver?.clear();
  }
}
