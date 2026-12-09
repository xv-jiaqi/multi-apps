// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tarojs/components', () => import('../../test-stubs/taro-dom'));

const taro = vi.hoisted(() => ({
  showToast: vi.fn(async () => undefined),
  setNavigationBarTitle: vi.fn(async () => undefined),
  navigateTo: vi.fn(async () => undefined),
  getStorageSync: vi.fn(() => ''),
  setStorageSync: vi.fn(),
  removeStorageSync: vi.fn(),
  getEnv: () => 'WEB',
  ENV_TYPE: { WEB: 'WEB', WEAPP: 'WEAPP' },
}));

vi.mock('@tarojs/taro', () => ({
  default: taro,
  ...taro,
  useDidShow: () => undefined,
}));

vi.mock('../../lib/apply-tab-bar-labels', () => ({ applyTabBarLabels: () => undefined }));

import { rootStore } from '../../stores/root-store';
import MePage from './index';

beforeEach(() => {
  rootStore.session.signOut();
  rootStore.locale.setLocale('zh-CN');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** CH-251 AC 251-1 on 「我的」: every button is reachable with Tab and fires on Enter / Space. */
describe('「我的」页键盘操作（H5）', () => {
  it('未登录：Tab 依次到「登录」「注册」，Enter 去登录页，Space 去注册页', async () => {
    const user = userEvent.setup();
    render(<MePage />);

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '登录' }));
    await user.keyboard('{Enter}');
    expect(taro.navigateTo).toHaveBeenCalledTimes(1);
    expect(taro.navigateTo).toHaveBeenLastCalledWith({ url: '/pages/auth/login/index' });

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '注册' }));
    await user.keyboard(' ');
    expect(taro.navigateTo).toHaveBeenCalledTimes(2);
    expect(taro.navigateTo).toHaveBeenLastCalledWith({ url: '/pages/auth/register/index' });
  });

  it('已登录：Tab 到「退出登录」，Enter 退出登录并提示', async () => {
    rootStore.session.signIn('token', { id: 'u1', username: 'alice' });
    const user = userEvent.setup();
    render(<MePage />);

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '退出登录' }));
    await user.keyboard('{Enter}');
    expect(rootStore.session.isAuthenticated).toBe(false);
    expect(taro.showToast).toHaveBeenCalledTimes(1);
  });

  it('英文下按钮同样可 Tab、可 Enter', async () => {
    rootStore.locale.setLocale('en-US');
    const user = userEvent.setup();
    render(<MePage />);

    await user.tab();
    const login = screen.getByRole('button', { name: /sign in|log in|login/i });
    expect(document.activeElement).toBe(login);
    await user.keyboard('{Enter}');
    expect(taro.navigateTo).toHaveBeenCalledWith({ url: '/pages/auth/login/index' });
  });
});
