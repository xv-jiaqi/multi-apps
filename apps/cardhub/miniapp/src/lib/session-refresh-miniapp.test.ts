import { beforeEach, describe, expect, it, vi } from 'vitest';

const taro = vi.hoisted(() => ({
  network: null as null | ((result: { isConnected: boolean }) => void),
  getStorageSync: vi.fn(() => ''),
  setStorageSync: vi.fn(),
  removeStorageSync: vi.fn(),
}));
vi.mock('@tarojs/taro', () => ({
  default: {
    ...taro,
    onNetworkStatusChange: (cb: (result: { isConnected: boolean }) => void) => {
      taro.network = cb;
    },
  },
}));

const me = vi.hoisted(() => vi.fn());
vi.mock('./trpc', () => ({ trpc: { auth: { me: { query: me } } } }));

import { rootStore } from '../stores/root-store';
import {
  refreshMiniappSession,
  resetMiniappSessionRefreshForTests,
  retryMiniappSessionOnShow,
  watchMiniappNetworkForSession,
} from './session-refresh-miniapp';

const ADMIN = { id: 'adm', username: 'adm', role: 'admin', bannedAt: null };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  resetMiniappSessionRefreshForTests();
  me.mockReset();
  rootStore.session.signOut();
  rootStore.session.signIn('token-adm', {
    id: 'adm',
    username: 'adm',
    role: 'admin',
    bannedAt: null,
  });
});

describe('miniapp auth.me refresh (CH-261 4-5, AC6)', () => {
  it('cold start: asks auth.me once and then shows admin buttons', async () => {
    me.mockResolvedValue(ADMIN);
    expect(rootStore.session.sessionRefreshed).toBe(false);
    await refreshMiniappSession();
    expect(me).toHaveBeenCalledTimes(1);
    expect(rootStore.session.isActiveAdmin && rootStore.session.sessionRefreshed).toBe(true);
  });

  it('offline start: stays hidden, then asks once when the network comes back', async () => {
    watchMiniappNetworkForSession();
    me.mockRejectedValueOnce(new Error('offline'));
    await refreshMiniappSession();
    expect(rootStore.session.sessionRefreshed).toBe(false);

    me.mockResolvedValue(ADMIN);
    taro.network?.({ isConnected: false });
    await flush();
    expect(me).toHaveBeenCalledTimes(1);
    taro.network?.({ isConnected: true });
    await flush();
    expect(me).toHaveBeenCalledTimes(2);
    expect(rootStore.session.sessionRefreshed).toBe(true);

    taro.network?.({ isConnected: true });
    await flush();
    expect(me).toHaveBeenCalledTimes(2);
  });

  it('asks once more when the miniapp comes back to the foreground after a failure', async () => {
    me.mockRejectedValueOnce(new Error('offline'));
    await refreshMiniappSession();
    me.mockResolvedValue(ADMIN);
    retryMiniappSessionOnShow();
    await flush();
    expect(me).toHaveBeenCalledTimes(2);
    expect(rootStore.session.sessionRefreshed).toBe(true);
    retryMiniappSessionOnShow();
    await flush();
    expect(me).toHaveBeenCalledTimes(2);
  });

  it('does not retry on show when the launch request succeeded', async () => {
    me.mockResolvedValue(ADMIN);
    await refreshMiniappSession();
    retryMiniappSessionOnShow();
    await flush();
    expect(me).toHaveBeenCalledTimes(1);
  });

  it('banned admin: auth.me returns bannedAt, so admin buttons stay hidden', async () => {
    me.mockResolvedValue({ ...ADMIN, bannedAt: '2026-12-01T00:00:00.000Z' });
    await refreshMiniappSession();
    expect(rootStore.session.sessionRefreshed).toBe(true);
    expect(rootStore.session.isActiveAdmin).toBe(false);
  });

  it('does not ask auth.me when signed out', async () => {
    rootStore.session.signOut();
    await refreshMiniappSession();
    expect(me).not.toHaveBeenCalled();
  });
});

describe('signing in after launch', () => {
  it('asks auth.me for the new token when the launch happened signed out', async () => {
    rootStore.session.signOut();
    await refreshMiniappSession();
    expect(me).not.toHaveBeenCalled();
    rootStore.session.signIn('token-adm', { id: 'adm', username: 'adm', role: 'admin' });
    me.mockResolvedValue(ADMIN);
    const { refreshMiniappSessionAfterSignIn } = await import('./session-refresh-miniapp');
    refreshMiniappSessionAfterSignIn();
    await flush();
    expect(me).toHaveBeenCalledTimes(1);
    expect(rootStore.session.isActiveAdmin && rootStore.session.sessionRefreshed).toBe(true);
  });

  it('ignores an auth.me answer that arrives after the account changed', async () => {
    let resolveMe: (value: typeof ADMIN) => void = () => {};
    me.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMe = resolve;
        }),
    );
    const pending = refreshMiniappSession();
    rootStore.session.signIn('token-other', { id: 'u2', username: 'bob', role: 'user' });
    resolveMe(ADMIN);
    await pending;
    expect(rootStore.session.user?.id).toBe('u2');
    expect(rootStore.session.sessionRefreshed).toBe(false);
  });
});
