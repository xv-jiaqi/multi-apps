vi.mock('../lib/session-refresh-miniapp', () => ({
  refreshMiniappSessionAfterSignIn: () => undefined,
}));
// @vitest-environment jsdom
/**
 * CH-256 B / CH-249 scope 1: every mini-program write entry (forum topic,
 * forum reply, trade publish, report) refreshes the visit report before the
 * write request, never waits more than 3 s for it, and never loses the write
 * or leaves the submit button locked when the refresh fails.
 * The real reporter runs; only wx.login and recordMiniappVisit are fakes.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tarojs/components', () => import('../test-stubs/taro-dom'));

const lifecycle = vi.hoisted(() => ({ didShow: undefined as undefined | (() => void) }));

const taro = vi.hoisted(() => ({
  showToast: vi.fn(async () => undefined),
  setNavigationBarTitle: vi.fn(async () => undefined),
  navigateTo: vi.fn(async () => undefined),
  redirectTo: vi.fn(async () => undefined),
  switchTab: vi.fn(async () => undefined),
  navigateBack: vi.fn(async () => undefined),
  getCurrentPages: vi.fn(() => [{}, {}]),
  stopPullDownRefresh: vi.fn(async () => undefined),
  pxTransform: (size: number) => `${size}px`,
  getStorageSync: vi.fn(() => ''),
  setStorageSync: vi.fn(),
  removeStorageSync: vi.fn(),
  getEnv: () => 'WEB',
  ENV_TYPE: { WEB: 'WEB', WEAPP: 'WEAPP' },
}));

vi.mock('@tarojs/taro', () => ({
  default: taro,
  ...taro,
  useDidHide: () => undefined,
  useDidShow: (fn: () => void) => {
    lifecycle.didShow = fn;
  },
  usePullDownRefresh: () => undefined,
  useRouter: () => ({ params: { slug: 'topic-1', cardSlug: 'aurora-knight' } }),
}));

const api = vi.hoisted(() => ({
  events: [] as string[],
  createTopic: vi.fn(),
  topicBySlug: vi.fn(),
  listReplies: vi.fn(),
  createReply: vi.fn(),
  publish: vi.fn(),
  bySlug: vi.fn(),
  reportCreate: vi.fn(),
}));

vi.mock('../lib/trpc', () => ({
  trpc: {
    forum: {
      topics: { bySlug: { query: api.topicBySlug }, create: { mutate: api.createTopic } },
      replies: { list: { query: api.listReplies }, create: { mutate: api.createReply } },
    },
    listings: { publish: { mutate: api.publish } },
    cards: { bySlug: { query: api.bySlug } },
    reports: { create: { mutate: api.reportCreate } },
  },
}));

const wx = vi.hoisted(() => ({
  weapp: true,
  clock: 1_000_000,
  login: vi.fn(async () => ({ code: 'code-1' })),
  report: vi.fn(async (_input: { code: string }) => ({ ok: true })),
}));

vi.mock('../lib/miniapp-visit', async () => {
  const { createMiniappVisitReporter } = await import('../lib/create-miniapp-visit-reporter');
  return {
    miniappVisit: createMiniappVisitReporter({
      isWeapp: () => wx.weapp,
      isAuthenticated: () => true,
      userId: () => 'alice',
      now: () => wx.clock,
      login: async () => {
        api.events.push('wx.login');
        return wx.login();
      },
      report: async (input) => {
        api.events.push('recordMiniappVisit');
        return wx.report(input);
      },
    }),
  };
});

const stores = vi.hoisted(() => ({
  locale: { locale: 'zh-CN' as const },
  session: {
    token: 'session-token',
    isAuthenticated: true,
    user: { id: 'alice', username: 'alice' },
  },
}));
vi.mock('../stores/root-store', () => ({ useStores: () => stores }));
vi.mock('../lib/apply-tab-bar-labels', () => ({ applyTabBarLabels: vi.fn() }));

import ForumNewPage from './forum/new/index';
import ForumDetailPage from './forum/detail/index';
import TradePublishPage from './trade/publish/index';
import { ReportEntry } from '../components/report-entry';
import { miniappVisit } from '../lib/miniapp-visit';
import {
  MINIAPP_VISIT_ENSURE_FRESH_TIMEOUT_MS,
  MINIAPP_VISIT_STALE_MS,
} from '../lib/create-miniapp-visit-reporter';
import { resetListRefreshFlags } from '../lib/list-refresh';
import { forgetAllListSessions } from '../lib/list-session';
import { resetQueuedStatusToast } from '../lib/status-toast';

const TOPIC_ID = '11111111-1111-4111-8111-111111111111';

function topicDetail() {
  return {
    id: TOPIC_ID,
    slug: 'topic-1',
    title: '话题 1',
    excerpt: '摘要',
    body: '正文',
    pinned: false,
    editedAt: null,
    createdAt: '2026-11-20T08:00:00.000Z',
    updatedAt: '2026-11-20T08:00:00.000Z',
    editableUntil: '2026-11-20T08:15:00.000Z',
    serverNow: '2026-11-25T00:00:00.000Z',
    author: { id: 'u2', username: 'bob' },
    replyCount: 0,
    safetyStatus: 'pass',
    replies: [],
    replyNextCursor: null,
  };
}

async function click(el: Element | null) {
  await act(async () => {
    (el as HTMLElement).click();
  });
}

type Flow = {
  name: string;
  mutate: ReturnType<typeof vi.fn>;
  mount: () => Promise<void>;
  submit: () => Promise<void>;
  submitButton: () => HTMLButtonElement;
};

const primary =
  (selector = 'button.primary-button') =>
  () =>
    document.querySelector(selector) as HTMLButtonElement;

const flows: Flow[] = [
  {
    name: 'forum topic',
    mutate: api.createTopic,
    mount: async () => {
      render(<ForumNewPage />);
      await act(async () => {
        lifecycle.didShow?.();
      });
      fireEvent.change(screen.getByPlaceholderText('一句话概括你想讨论的内容'), {
        target: { value: '新话题标题' },
      });
      fireEvent.change(document.querySelector('textarea')!, {
        target: { value: '新话题正文内容' },
      });
    },
    submit: () => click(primary()()),
    submitButton: primary(),
  },
  {
    name: 'forum reply',
    mutate: api.createReply,
    mount: async () => {
      api.topicBySlug.mockResolvedValue(topicDetail());
      render(<ForumDetailPage />);
      await act(async () => {
        lifecycle.didShow?.();
      });
      const input = await screen.findByPlaceholderText('说点什么…');
      fireEvent.change(input, { target: { value: '这是一条回帖内容' } });
    },
    submit: () => click(primary()()),
    submitButton: primary(),
  },
  {
    name: 'trade publish',
    mutate: api.publish,
    mount: async () => {
      api.bySlug.mockResolvedValue({
        slug: 'aurora-knight',
        name: '极光骑士',
        imageUrl: null,
        seriesTitle: '极光',
      });
      render(<TradePublishPage />);
      await act(async () => {
        lifecycle.didShow?.();
      });
      await screen.findByText('极光骑士');
      const inputs = Array.from(document.querySelectorAll('input')) as HTMLInputElement[];
      const contact = inputs.find((el) => el.getAttribute('maxlength') === '200');
      fireEvent.change(contact!, { target: { value: 'wx: me' } });
    },
    submit: () => click(primary()()),
    submitButton: primary(),
  },
  {
    name: 'report',
    mutate: api.reportCreate,
    mount: async () => {
      render(<ReportEntry targetType="COMMENT" targetId="00000000-0000-4000-8000-0000000000a1" />);
      await click(document.querySelector('.report-entry__trigger'));
      await waitFor(() => expect(document.querySelector('.report-entry__form')).not.toBeNull());
    },
    submit: () => click(primary('.report-entry__form button.primary-button')()),
    submitButton: primary('.report-entry__form button.primary-button'),
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  api.events.length = 0;
  wx.weapp = true;
  wx.clock = 1_000_000;
  wx.login.mockImplementation(async () => ({ code: 'code-1' }));
  wx.report.mockImplementation(async () => ({ ok: true }));
  miniappVisit.reset();
  lifecycle.didShow = undefined;
  api.listReplies.mockResolvedValue({ items: [], nextCursor: null });
  api.createTopic.mockImplementation(async () => {
    api.events.push('mutate');
    return { slug: 'new-topic', safetyStatus: 'unchecked' };
  });
  api.createReply.mockImplementation(async () => {
    api.events.push('mutate');
    return { id: 'r1', safetyStatus: 'unchecked' };
  });
  api.publish.mockImplementation(async () => {
    api.events.push('mutate');
    return { id: 'l1', safetyStatus: 'unchecked' };
  });
  api.reportCreate.mockImplementation(async () => {
    api.events.push('mutate');
    return { ok: true };
  });
  resetListRefreshFlags();
  forgetAllListSessions();
  resetQueuedStatusToast();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe.each(flows)('$name submit refreshes the miniapp visit first', (flow) => {
  it('reports the visit before the write when the last report is stale', async () => {
    await flow.mount();
    await flow.submit();
    await waitFor(() => expect(flow.mutate).toHaveBeenCalledTimes(1));
    expect(api.events).toEqual(['wx.login', 'recordMiniappVisit', 'mutate']);
    expect(wx.report).toHaveBeenCalledWith({ code: 'code-1' });
  });

  it('does not call wx.login again within 100 minutes of the last successful report', async () => {
    await miniappVisit.ensureFresh();
    api.events.length = 0;
    wx.clock += MINIAPP_VISIT_STALE_MS - 60_000;
    await flow.mount();
    await flow.submit();
    await waitFor(() => expect(flow.mutate).toHaveBeenCalledTimes(1));
    expect(api.events).toEqual(['mutate']);
  });

  it('reports again once the last report is older than 100 minutes', async () => {
    await miniappVisit.ensureFresh();
    api.events.length = 0;
    wx.clock += MINIAPP_VISIT_STALE_MS + 1_000;
    await flow.mount();
    await flow.submit();
    await waitFor(() => expect(flow.mutate).toHaveBeenCalledTimes(1));
    expect(api.events).toEqual(['wx.login', 'recordMiniappVisit', 'mutate']);
  });

  it('skips the report outside WeChat and still sends the write', async () => {
    wx.weapp = false;
    await flow.mount();
    await flow.submit();
    await waitFor(() => expect(flow.mutate).toHaveBeenCalledTimes(1));
    expect(api.events).toEqual(['mutate']);
  });

  it('still sends the write when wx.login throws', async () => {
    wx.login.mockRejectedValue(new Error('wx.login:fail'));
    await flow.mount();
    await flow.submit();
    await waitFor(() => expect(flow.mutate).toHaveBeenCalledTimes(1));
    expect(api.events).toEqual(['wx.login', 'mutate']);
  });

  it('still sends the write when recordMiniappVisit fails', async () => {
    wx.report.mockRejectedValue(new Error('network'));
    await flow.mount();
    await flow.submit();
    await waitFor(() => expect(flow.mutate).toHaveBeenCalledTimes(1));
    expect(api.events).toEqual(['wx.login', 'recordMiniappVisit', 'mutate']);
  });

  it('sends the write after 3 s when the report hangs, and does not wait longer', async () => {
    let release: () => void = () => undefined;
    wx.login.mockImplementation(
      () => new Promise<{ code: string }>((resolve) => (release = () => resolve({ code: 'late' }))),
    );
    await flow.mount();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => {
      flow.submitButton().click();
    });
    await vi.advanceTimersByTimeAsync(MINIAPP_VISIT_ENSURE_FRESH_TIMEOUT_MS - 1);
    expect(flow.mutate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    vi.useRealTimers();
    await waitFor(() => expect(flow.mutate).toHaveBeenCalledTimes(1));
    expect(api.events).toEqual(['wx.login', 'mutate']);
    await act(async () => {
      release();
    });
  });

  it('keeps the submit usable: a failed refresh plus a failed write accepts a retry', async () => {
    wx.login.mockRejectedValue(new Error('wx.login:fail'));
    flow.mutate.mockReset();
    flow.mutate.mockRejectedValue(new Error('boom'));
    await flow.mount();
    await flow.submit();
    await waitFor(() => expect(flow.mutate).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(flow.submitButton().disabled).toBe(false));
    await flow.submit();
    await waitFor(() => expect(flow.mutate).toHaveBeenCalledTimes(2));
  });
});
