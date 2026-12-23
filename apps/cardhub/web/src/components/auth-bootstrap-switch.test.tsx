import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { appRoutes } from '../app';
import { TrpcProvider } from '../lib/trpc';
import { rootStore } from '../stores/root-store';

// Real tRPC client, react-query cache and router; only the network is replaced.
type Me = { id: string; username: string; role: string; bannedAt: string | null };

const ADMIN_A: Me = { id: 'a1', username: 'admin_a', role: 'admin', bannedAt: null };
const USER_B: Me = { id: 'b1', username: 'user_b', role: 'user', bannedAt: null };
const ADMIN_C: Me = { id: 'c1', username: 'admin_c', role: 'admin', bannedAt: null };
const ACCOUNTS: Record<string, { token: string; user: Me }> = {
  admin_a: { token: 'token-a', user: ADMIN_A },
  user_b: { token: 'token-b', user: USER_B },
  admin_c: { token: 'token-c', user: ADMIN_C },
};
const BY_TOKEN: Record<string, Me> = { 'token-a': ADMIN_A, 'token-b': USER_B, 'token-c': ADMIN_C };

const net = {
  meCalls: [] as string[],
  holdMe: false,
  gates: new Map<string, () => void>(),
  holdTokens: new Set<string>(),
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = new URL(url, 'http://localhost').pathname;
  const procs = decodeURIComponent(path.split('/trpc/')[1] ?? '').split(',');
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  const bearer = (headers.get('authorization') ?? '').replace(/^Bearer /, '');
  const body: unknown[] = [];
  for (const proc of procs) {
    if (proc === 'auth.login') {
      const raw: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      const first = isRecord(raw) && isRecord(raw['0']) ? raw['0'] : raw;
      const payload = isRecord(first) && isRecord(first.json) ? first.json : first;
      const identifier =
        isRecord(payload) && typeof payload.identifier === 'string' ? payload.identifier : '';
      const account = ACCOUNTS[identifier];
      if (!account) throw new Error(`unknown account ${identifier}`);
      body.push({ result: { data: { token: account.token, user: account.user } } });
    } else if (proc === 'auth.me') {
      net.meCalls.push(bearer);
      if (net.holdMe) await new Promise(() => {});
      if (net.holdTokens.has(bearer)) {
        await new Promise<void>((resolve) => net.gates.set(bearer, resolve));
      }
      body.push({ result: { data: BY_TOKEN[bearer] ?? null } });
    } else if (proc === 'notifications.unreadCount') {
      body.push({ result: { data: { count: 0 } } });
    } else {
      body.push({ result: { data: { items: [], nextCursor: null } } });
    }
  }
  return json(body);
}

let router: ReturnType<typeof createMemoryRouter>;
function renderApp(path = '/') {
  router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  return render(
    <TrpcProvider>
      <RouterProvider router={router} />
    </TrpcProvider>,
  );
}

const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

async function loginAs(identifier: string) {
  const user = userEvent.setup();
  await act(async () => {
    await router.navigate('/login');
  });
  const identifierInput = await screen.findByLabelText(/用户名|邮箱/);
  await user.type(identifierInput, identifier);
  await user.type(screen.getByLabelText(/密码/), 'password-123');
  const form = identifierInput.closest('form');
  if (!(form instanceof HTMLFormElement)) throw new Error('no form');
  await user.click(within(form).getByRole('button', { name: '登录' }));
  await waitFor(() => expect(router.state.location.pathname).not.toBe('/login'));
}

async function signOut() {
  const user = userEvent.setup();
  const buttons = screen.getAllByRole('button', { name: '退出登录', hidden: true });
  const button = buttons[0];
  if (!button) throw new Error('没有退出登录按钮');
  await user.click(button);
  await waitFor(() => expect(rootStore.session.token).toBeNull());
}

function avatarNames() {
  return screen
    .queryAllByRole('button')
    .map((b) => b.getAttribute('aria-label') ?? '')
    .filter((label) => label.includes('的个人中心'));
}

async function adminLinksInMenu(username: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: `@${username} 的个人中心` }));
  const menu = document.getElementById('account-menu');
  if (!(menu instanceof HTMLElement)) throw new Error('头像菜单没有打开');
  const count = within(menu)
    .queryAllByRole('link')
    .filter((link) => /^\/(admin|reports)/.test(link.getAttribute('href') ?? '')).length;
  await user.keyboard('{Escape}');
  return count;
}

beforeEach(() => {
  rootStore.locale.setLocale('zh-CN');
  rootStore.session.signOut();
  window.localStorage.clear();
  net.meCalls = [];
  net.holdMe = false;
  net.gates = new Map();
  net.holdTokens = new Set();
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});

afterEach(() => {
  vi.unstubAllGlobals();
  rootStore.session.signOut();
});

describe('auth.me follows the current token when the account switches without signing out', () => {
  it('shows B, not the cached admin A, after A logs in as B on /login', async () => {
    renderApp();
    await loginAs('admin_a');
    await waitFor(() => expect(rootStore.session.user?.id).toBe('a1'));
    await settle();
    expect(await adminLinksInMenu('admin_a')).toBeGreaterThan(0);

    await loginAs('user_b');
    await settle(300);
    expect(net.meCalls).toContain('token-b');
    expect(rootStore.session.token).toBe('token-b');
    expect(rootStore.session.user?.id).toBe('b1');
    expect(avatarNames()).toEqual(['@user_b 的个人中心']);
    expect(await adminLinksInMenu('user_b')).toBe(0);
  });

  it('shows the admin A again after B logs in as A on /login', async () => {
    renderApp();
    await loginAs('user_b');
    await settle();
    await loginAs('admin_a');
    await settle(300);
    expect(rootStore.session.user?.id).toBe('a1');
    expect(avatarNames()).toEqual(['@admin_a 的个人中心']);
    expect(await adminLinksInMenu('admin_a')).toBeGreaterThan(0);
  });

  it('signs in again correctly after signing out', async () => {
    renderApp();
    await loginAs('admin_a');
    await settle();
    await signOut();
    await settle();
    await loginAs('user_b');
    await settle(300);
    expect(rootStore.session.user?.id).toBe('b1');
    expect(avatarNames()).toEqual(['@user_b 的个人中心']);
    expect(await adminLinksInMenu('user_b')).toBe(0);
  });
});

describe('switching accounts while the previous auth.me is still in flight', () => {
  it('requests auth.me with C token, shows C admin entry, and ignores A late response', async () => {
    net.holdTokens.add('token-a');
    renderApp();
    await loginAs('admin_a');
    await waitFor(() => expect(net.meCalls).toContain('token-a'));
    expect(rootStore.session.sessionRefreshed).toBe(false);

    await loginAs('admin_c');
    await settle(300);
    expect(net.meCalls).toContain('token-c');
    await waitFor(() => expect(rootStore.session.user?.id).toBe('c1'));
    await waitFor(() => expect(rootStore.session.sessionRefreshed).toBe(true));
    expect(await adminLinksInMenu('admin_c')).toBeGreaterThan(0);

    await act(async () => {
      net.gates.get('token-a')?.();
    });
    await settle(300);
    expect(rootStore.session.token).toBe('token-c');
    expect(rootStore.session.user?.id).toBe('c1');
    expect(avatarNames()).toEqual(['@admin_c 的个人中心']);
    expect(await adminLinksInMenu('admin_c')).toBeGreaterThan(0);
  });
});
