import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { appRoutes } from '../app';
import { TrpcProvider } from '../lib/trpc';
import { rootStore } from '../stores/root-store';

// Real tRPC client and react-query cache; only the network is replaced, so the
// request log is the evidence of what the browser asked the API.
type Me = {
  id: string;
  username: string;
  role: string;
  bannedAt: string | null;
};

const ACTIVE_ADMIN: Me = { id: 'a1', username: 'qa_admin', role: 'admin', bannedAt: null };

const net = {
  meCalls: 0,
  me: ACTIVE_ADMIN as Me,
  holdMe: null as Promise<void> | null,
  failMe: false,
  log: [] as string[],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function fakeFetch(input: RequestInfo | URL): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = new URL(url, 'http://localhost').pathname;
  const procs = decodeURIComponent(path.split('/trpc/')[1] ?? '').split(',');
  const body: unknown[] = [];
  for (const proc of procs) {
    net.log.push(proc);
    if (proc === 'auth.me') {
      net.meCalls += 1;
      if (net.holdMe) await net.holdMe;
      if (net.failMe) {
        body.push({
          error: {
            message: 'x',
            code: -32603,
            data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 },
          },
        });
        continue;
      }
      body.push({ result: { data: net.me } });
    } else if (proc === 'notifications.unreadCount') {
      body.push({ result: { data: { count: 0 } } });
    } else {
      body.push({ result: { data: { items: [], nextCursor: null } } });
    }
  }
  const failed = body.some(
    (entry) => typeof entry === 'object' && entry !== null && 'error' in entry,
  );
  return json(body, failed ? 500 : 200);
}

function renderApp() {
  const router = createMemoryRouter(appRoutes, { initialEntries: ['/'] });
  return render(
    <TrpcProvider>
      <RouterProvider router={router} />
    </TrpcProvider>,
  );
}

async function openAccountMenu() {
  const user = userEvent.setup();
  const avatar = await screen.findByRole('button', { name: '@qa_admin 的个人中心' });
  await user.click(avatar);
  const menu = document.getElementById('account-menu');
  if (!(menu instanceof HTMLElement)) throw new Error('头像菜单没有打开');
  return menu;
}

function adminLinkCount(menu: HTMLElement) {
  return within(menu)
    .queryAllByRole('link')
    .filter((link) => /^\/(admin|reports)/.test(link.getAttribute('href') ?? '')).length;
}

beforeEach(() => {
  rootStore.locale.setLocale('zh-CN');
  rootStore.session.signOut();
  window.localStorage.clear();
  net.meCalls = 0;
  net.me = ACTIVE_ADMIN;
  net.holdMe = null;
  net.failMe = false;
  net.log = [];
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});

afterEach(() => {
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  rootStore.session.signOut();
});

describe('account menu admin group waits for auth.me (CH-218 §9-7)', () => {
  it('does not show the cached admin group until auth.me returns, then shows it', async () => {
    let release = () => {};
    net.holdMe = new Promise<void>((resolve) => {
      release = resolve;
    });
    rootStore.session.signIn('token', ACTIVE_ADMIN);
    renderApp();
    await waitFor(() => expect(net.meCalls).toBe(1));
    const menu = await openAccountMenu();
    expect(adminLinkCount(menu)).toBe(0);
    expect(within(menu).queryByText('管理')).not.toBeInTheDocument();

    await act(async () => {
      release();
    });
    await waitFor(() => expect(adminLinkCount(menu)).toBe(6));
  });

  it('never shows the group when the cached session is an active admin but auth.me says banned', async () => {
    let release = () => {};
    net.holdMe = new Promise<void>((resolve) => {
      release = resolve;
    });
    net.me = { ...ACTIVE_ADMIN, bannedAt: '2026-12-23T00:00:00.000Z' };
    rootStore.session.signIn('token', ACTIVE_ADMIN);
    renderApp();
    await waitFor(() => expect(net.meCalls).toBe(1));
    const menu = await openAccountMenu();
    const seen: number[] = [adminLinkCount(menu)];
    const observer = new MutationObserver(() => seen.push(adminLinkCount(menu)));
    observer.observe(menu, { childList: true, subtree: true });
    await act(async () => {
      release();
    });
    await waitFor(() => expect(rootStore.session.isBanned).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    observer.disconnect();
    expect(seen.every((count) => count === 0)).toBe(true);
  });

  it('keeps the group hidden when auth.me fails', async () => {
    net.failMe = true;
    rootStore.session.signIn('token', ACTIVE_ADMIN);
    renderApp();
    await waitFor(() => expect(net.meCalls).toBe(1));
    const menu = await openAccountMenu();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(adminLinkCount(menu)).toBe(0);
  });
});

describe('auth.me staleTime (需求池第 36 条 b)', () => {
  it('refetches auth.me when the window regains focus after 30 s, and hides the group once banned', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      rootStore.session.signIn('token', ACTIVE_ADMIN);
      renderApp();
      await waitFor(() => expect(net.meCalls).toBe(1));
      const menu = await openAccountMenu();
      await waitFor(() => expect(adminLinkCount(menu)).toBe(6));

      // Within 30 s the data is fresh: focus does not refetch.
      await act(async () => {
        vi.advanceTimersByTime(10_000);
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(net.meCalls).toBe(1);
      expect(adminLinkCount(menu)).toBe(6);

      // Banned elsewhere; after more than 30 s the next focus refetches.
      net.me = { ...ACTIVE_ADMIN, bannedAt: '2026-12-23T00:00:00.000Z' };
      await act(async () => {
        vi.advanceTimersByTime(31_000);
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await waitFor(() => expect(net.meCalls).toBe(2));
      await waitFor(() => expect(adminLinkCount(menu)).toBe(0));
    } finally {
      vi.useRealTimers();
    }
  });
});

const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
async function failThenSucceedOn(trigger: () => Promise<void>) {
  net.failMe = true;
  rootStore.session.signIn('token', ACTIVE_ADMIN);
  renderApp();
  await waitFor(() => expect(net.meCalls).toBe(1));
  await settle();
  const menu = await openAccountMenu();
  expect(adminLinkCount(menu)).toBe(0);
  net.failMe = false;
  await trigger();
  await waitFor(() => expect(net.meCalls).toBe(2));
  await waitFor(() => expect(adminLinkCount(menu)).toBe(6));
}
describe('auth.me refetches after a failure (CH-218 §9-7 v1.4)', () => {
  it('refetches once when the window regains focus, then shows the admin group', async () => {
    await failThenSucceedOn(async () => {
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
    });
  });
  it('refetches once when the network comes back (offline then online), then shows the admin group', async () => {
    await failThenSucceedOn(async () => {
      await act(async () => {
        window.dispatchEvent(new Event('offline'));
      });
      await settle(50);
      expect(net.meCalls).toBe(1);
      await act(async () => {
        window.dispatchEvent(new Event('online'));
      });
    });
  });
  it('does not poll after a failure', async () => {
    net.failMe = true;
    rootStore.session.signIn('token', ACTIVE_ADMIN);
    renderApp();
    await waitFor(() => expect(net.meCalls).toBe(1));
    await settle(3000);
    expect(net.meCalls).toBe(1);
  });
});
