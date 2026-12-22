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

  signIn(token: string, user: SessionUser): void {
    this.token = token;
    this.user = user;
    this.driver?.set({ token, user });
  }

  signOut(): void {
    this.token = null;
    this.user = null;
    this.driver?.clear();
  }
}
