import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { appRoutes } from './app';
import { TrpcProvider } from './lib/trpc';
import { rootStore } from './stores/root-store';

const ADMIN_ONLY = '仅管理员可以管理内容';
// Shown to every banned account, admin or not; not part of the admin-only state.
const BANNED_NOTICE =
  '你的账号已被封禁你仍然可以浏览内容、管理自己的交易意向和账号设置，但不能发表评论、话题、回帖、交易意向，也不能举报。';

const ROUTES = [
  ['/admin/catalog/import', '导入 JSON'],
  ['/admin/catalog/series/new', '新建系列'],
  ['/admin/catalog/categories/new', '新建品类'],
  ['/admin/releases/new', '新建条目'],
] as const;

function renderRoute(path: string) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  return render(
    <TrpcProvider>
      <RouterProvider router={router} />
    </TrpcProvider>,
  );
}

beforeEach(() => {
  rootStore.locale.setLocale('zh-CN');
  rootStore.session.signOut();
});

describe('banned admin on admin routes (#362 regression)', () => {
  it.each(ROUTES)('shows a non-admin the admin-only notice on %s', async (path) => {
    rootStore.session.signIn('token', { id: 'u1', username: 'ada', role: 'user' });
    renderRoute(path);
    expect(await screen.findByText(ADMIN_ONLY)).toBeInTheDocument();
  });

  it.each(ROUTES)('shows a banned admin the same admin-only notice on %s', async (path) => {
    rootStore.session.signIn('token', {
      id: 'a2',
      username: 'qa_admin_banned',
      role: 'admin',
      bannedAt: '2026-12-20T00:00:00.000Z',
    });
    renderRoute(path);
    expect(await screen.findByText(ADMIN_ONLY)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('lets an active admin open the catalog import page', async () => {
    rootStore.session.signIn('token', {
      id: 'a1',
      username: 'qa_admin',
      role: 'admin',
      bannedAt: null,
    });
    renderRoute('/admin/catalog/import');
    expect(await screen.findByRole('heading', { level: 1, name: '导入 JSON' })).toBeInTheDocument();
    expect(screen.queryByText(ADMIN_ONLY)).not.toBeInTheDocument();
  });
});

async function mainTextFor(
  path: string,
  user: { id: string; username: string; role: string; bannedAt?: string | null },
): Promise<string> {
  rootStore.session.signIn('token', user);
  const view = renderRoute(path);
  const main = await view.findByRole('main');
  await new Promise((resolve) => setTimeout(resolve, 50));
  const text = (main.textContent ?? '').replace(BANNED_NOTICE, '');
  view.unmount();
  return text;
}

const NON_ADMIN = { id: 'u1', username: 'ada', role: 'user' };
const BANNED_ADMIN = {
  id: 'a2',
  username: 'qa_admin_banned',
  role: 'admin',
  bannedAt: '2026-12-20T00:00:00.000Z',
};

describe('banned admin sees what a non-admin sees (#362 regression)', () => {
  it.each([
    ...ROUTES.map(([path]) => path),
    '/admin/users',
    '/admin/audit',
    '/admin/releases',
    '/admin/catalog',
    '/reports',
  ])('renders %s for a banned admin exactly as for a non-admin', async (path) => {
    const nonAdmin = await mainTextFor(path, NON_ADMIN);
    const bannedAdmin = await mainTextFor(path, BANNED_ADMIN);
    expect(bannedAdmin).toBe(nonAdmin);
  });
});

const REPORTS_ADMIN_ONLY = '仅管理员可查看举报队列';
const GUARDED = [
  ...ROUTES.map(([path]) => [path, ADMIN_ONLY] as const),
  ['/reports', REPORTS_ADMIN_ONLY] as const,
];

// Sessions whose bannedAt is unknown: written by auth.register before it
// returned bannedAt, left over from an older version, or an empty string.
const UNKNOWN_BAN_SESSIONS = [
  ['without bannedAt', undefined],
  ['with an empty bannedAt', ''],
] as const;

describe('admin session without a known ban state is not an active admin (#376)', () => {
  it.each(
    UNKNOWN_BAN_SESSIONS.flatMap(([label, bannedAt]) =>
      GUARDED.map(([path, notice]) => [label, bannedAt, path, notice] as const),
    ),
  )(
    'shows the no-permission notice on %3$s to an admin %s',
    async (_label, bannedAt, path, notice) => {
      const user =
        bannedAt === undefined
          ? { id: 'a3', username: 'qa_admin_unknown', role: 'admin' }
          : { id: 'a3', username: 'qa_admin_unknown', role: 'admin', bannedAt };
      rootStore.session.signIn('token', user);
      renderRoute(path);
      expect(await screen.findByText(notice)).toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    },
  );

  it.each(GUARDED)(
    'still lets an admin with bannedAt null past the guard on %s',
    async (path, notice) => {
      rootStore.session.signIn('token', {
        id: 'a1',
        username: 'qa_admin',
        role: 'admin',
        bannedAt: null,
      });
      renderRoute(path);
      await screen.findByRole('main');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByText(notice)).not.toBeInTheDocument();
    },
  );
});
