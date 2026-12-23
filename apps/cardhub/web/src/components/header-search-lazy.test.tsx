import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { rootStore } from '../stores/root-store';
import { HeaderSearchLazy } from './header-search-lazy';

vi.mock('../lib/trpc', () => ({
  trpc: {
    search: {
      global: {
        useQuery: () => ({
          data: { cards: [], series: [] },
          isFetching: false,
          isError: false,
          isSuccess: true,
          refetch: vi.fn(),
        }),
      },
    },
  },
}));

function Location() {
  const location = useLocation();
  return <output aria-label="location">{location.pathname + location.search}</output>;
}

function renderLazy(
  load: () => Promise<{ HeaderSearch: React.ComponentType<{ placement: 'inline' | 'drawer' }> }>,
) {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <div className="w-56">
        <HeaderSearchLazy placement="inline" load={load} />
      </div>
      <Routes>
        <Route path="*" element={<Location />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('HeaderSearchLazy', () => {
  beforeEach(() => {
    rootStore.locale.setLocale('zh-CN');
  });

  it('shows the same search field before loading, and loads the search on focus', async () => {
    const user = userEvent.setup();
    const load = vi.fn(() => import('./header-search'));
    renderLazy(load);
    const input = screen.getByLabelText('全站搜索');
    expect(load).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-keyshortcuts', '/');

    await user.click(input);
    await waitFor(() =>
      expect(
        input.isConnected
          ? input.getAttribute('role')
          : screen.getByLabelText('全站搜索').getAttribute('role'),
      ).toBe('combobox'),
    );
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('全站搜索')).toHaveFocus();
  });

  it('keeps text typed before the chunk arrives', async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderLazy(() => gate.then(() => import('./header-search')));
    const input = screen.getByLabelText('全站搜索');
    await user.click(input);
    await user.keyboard('极光');
    expect(screen.getByLabelText('全站搜索')).toHaveValue('极光');
    release();
    await waitFor(() =>
      expect(screen.getByLabelText('全站搜索')).toHaveAttribute('role', 'combobox'),
    );
    expect(screen.getByLabelText('全站搜索')).toHaveValue('极光');
    expect(screen.getByLabelText('全站搜索')).toHaveFocus();
  });

  it('falls back to a plain search field that opens the search page when the chunk fails to load', async () => {
    const user = userEvent.setup();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderLazy(() => Promise.reject(new Error('chunk load failed')));
    const input = screen.getByLabelText('全站搜索');
    await user.click(input);
    await user.keyboard('极光');
    await waitFor(() => expect(screen.getByLabelText('全站搜索')).toHaveValue('极光'));
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(decodeURIComponent(screen.getByLabelText('location').textContent ?? '')).toBe(
        '/search?q=极光',
      ),
    );
    expect(screen.getByLabelText('全站搜索')).toBeInTheDocument();
    errors.mockRestore();
  });
});
