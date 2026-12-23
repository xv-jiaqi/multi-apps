import { useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { matchRoutes, MemoryRouter } from 'react-router';
import { t } from '@repo/shared';
import { rootStore } from '../stores/root-store';
import { addCalendarDays, shanghaiToday } from '../lib/shanghai-date';

type SeriesFixture = {
  slug: string;
  title: string;
  description: string | null;
  coverUrl: string | null;
  cardCount: number;
  releaseDate: string | null;
};

type CategoryFixture = {
  slug: string;
  name: string;
  description: string | null;
  seriesCount: number;
};

type ReleaseFixture = {
  id: string;
  title: string;
  releaseDate: string;
  region: 'CN' | 'JP' | 'GLOBAL' | null;
  note: string | null;
  sourceUrl: string | null;
  series: { slug: string; title: string; coverUrl: string | null } | null;
  category: { slug: string; name: string } | null;
};

type QueryState = {
  data: unknown;
  isLoading: boolean;
  isPending: boolean;
  isFetching: boolean;
  isError: boolean;
  error: { message: string } | null;
  errorUpdateCount: number;
  dataUpdatedAt: number;
  refetch: () => void;
};

const INJECTED = 'QA-INJECTED-xyz';

const harness = vi.hoisted(() => {
  let version = 0;
  const listeners = new Set<() => void>();
  return {
    version: () => version,
    emit() {
      version += 1;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    seriesInputs: [] as Array<Record<string, unknown> | undefined>,
    releaseInputs: [] as Array<{ from: string; to: string }>,
    newsInputs: [] as unknown[],
  };
});

function useBus() {
  useSyncExternalStore(harness.subscribe, harness.version, harness.version);
}

function queryState(data: unknown): QueryState {
  return {
    data,
    isLoading: false,
    isPending: false,
    isFetching: false,
    isError: false,
    error: null,
    errorUpdateCount: 0,
    dataUpdatedAt: 1,
    refetch: vi.fn(),
  };
}

const heroState = queryState({ items: [] });
const latestState = queryState({ items: [] });
const categoriesState = queryState({ items: [] });
const releasesState = queryState({ absent: true, items: [] });
const newsState = queryState({ items: [], nextCursor: null });

vi.mock('../lib/trpc', () => ({
  clearActiveQueryClient: vi.fn(),
  trpc: {
    search: {
      global: {
        useQuery: () => ({
          data: undefined,
          isLoading: false,
          isFetching: false,
          isPending: false,
          isError: false,
          errorUpdateCount: 0,
          dataUpdatedAt: 0,
        }),
      },
    },
    series: {
      list: {
        useQuery: (input?: Record<string, unknown>) => {
          useBus();
          harness.seriesInputs.push(input);
          return typeof input?.releasedOnOrBefore === 'string' ? heroState : latestState;
        },
      },
    },
    categories: {
      list: {
        useQuery: () => {
          useBus();
          return categoriesState;
        },
      },
    },
    news: {
      list: {
        useQuery: (input: unknown) => {
          useBus();
          harness.newsInputs.push(input);
          return newsState;
        },
      },
    },
  },
}));

vi.mock('../lib/releases-list', () => ({
  useReleasesList: (input: { from: string; to: string }) => {
    useBus();
    harness.releaseInputs.push(input);
    return releasesState;
  },
}));

import { appRoutes } from '../app';
import { HomePage } from './home';

function expectNoDeadInternalLinks() {
  const anchors = [...document.querySelectorAll('a')];
  const footer = document.querySelector('footer');
  const upcoming = document.getElementById('home-upcoming-title')?.closest('section');
  expect(footer?.querySelector('a[href="/calendar"]')).not.toBeNull();
  if (upcoming) {
    expect(upcoming.querySelector('a[href="/calendar"]')).not.toBeNull();
  }
  expect(document.querySelector('header a[href="/calendar"]')).not.toBeNull();

  for (const anchor of anchors) {
    const href = anchor.getAttribute('href');
    if (!href || !href.startsWith('/') || href.startsWith('//')) continue;
    const hashAt = href.indexOf('#');
    const withoutHash = hashAt === -1 ? href : href.slice(0, hashAt);
    const queryAt = withoutHash.indexOf('?');
    const pathname = queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt);
    const matched = matchRoutes(appRoutes, pathname)?.at(-1)?.route.path;
    expect(matched).toBeDefined();
    expect(matched).not.toBe('*');
  }
}

function renderHome() {
  render(
    <MemoryRouter>
      <HomePage />
    </MemoryRouter>,
  );
}

function series(
  partial: Partial<SeriesFixture> & Pick<SeriesFixture, 'slug' | 'title'>,
): SeriesFixture {
  return {
    description: '简介',
    coverUrl: null,
    cardCount: 2,
    releaseDate: '2024-03-15',
    ...partial,
  };
}

function fail(state: QueryState) {
  state.data = undefined;
  state.isLoading = false;
  state.isPending = false;
  state.isFetching = false;
  state.isError = true;
  state.error = { message: INJECTED };
  state.errorUpdateCount = 1;
  state.dataUpdatedAt = 0;
}

function loading(state: QueryState) {
  state.data = undefined;
  state.isLoading = true;
  state.isPending = true;
  state.isFetching = true;
  state.isError = false;
  state.error = null;
  state.errorUpdateCount = 0;
  state.dataUpdatedAt = 0;
}

function ready(state: QueryState, data: unknown) {
  state.data = data;
  state.isLoading = false;
  state.isPending = false;
  state.isFetching = false;
  state.isError = false;
  state.error = null;
  state.errorUpdateCount = 0;
  state.dataUpdatedAt = 1;
  state.refetch = vi.fn();
}

beforeEach(() => {
  rootStore.locale.setLocale('zh-CN');
  rootStore.session.signOut();
  harness.seriesInputs.length = 0;
  harness.releaseInputs.length = 0;
  ready(heroState, { items: [] });
  ready(latestState, { items: [] });
  ready(categoriesState, { items: [] });
  ready(releasesState, { absent: true, items: [] });
  ready(newsState, { items: [], nextCursor: null });
  harness.newsInputs.length = 0;
});

const release = (index: number): ReleaseFixture => ({
  id: `rel-${index}`,
  title: `发售${index}`,
  releaseDate: `2026-12-0${index + 1}`,
  region: 'CN',
  note: null,
  sourceUrl: null,
  series: null,
  category: null,
});

function update(change: () => void) {
  act(() => {
    change();
    harness.emit();
  });
}

function upcomingSection() {
  return (
    screen.queryByRole('heading', { level: 2, name: /即将发售|Coming soon/ })?.closest('section') ??
    null
  );
}

async function failThenRetry(
  locale: 'zh-CN' | 'en-US',
  result: unknown,
  how: 'keyboard' | 'mouse',
) {
  rootStore.locale.setLocale(locale);
  fail(releasesState);
  renderHome();
  const retry = screen.getByRole('button', { name: locale === 'zh-CN' ? '重试' : 'Retry' });
  retry.focus();
  releasesState.refetch = () => {
    ready(releasesState, result);
    harness.emit();
  };
  if (how === 'keyboard') {
    await userEvent.setup().keyboard('{Enter}');
  } else {
    await userEvent.setup().click(retry);
  }
}

const emptyCopy = {
  'zh-CN': '未来一年没有即将发售的条目',
  'en-US': 'No upcoming releases in the next year',
};

describe('CH-263 upcoming empty state after a retry', () => {
  for (const locale of ['zh-CN', 'en-US'] as const) {
    for (const how of ['keyboard', 'mouse'] as const) {
      for (const [label, result] of [
        ['0 items', { absent: false, items: [] }],
        ['NOT_FOUND', { absent: true, items: [] }],
      ] as const) {
        it(`${locale} ${how}: a retry that returns ${label} keeps the block as an empty state and focuses its text`, async () => {
          await failThenRetry(locale, result, how);
          const section = upcomingSection();
          expect(section).not.toBeNull();
          const empty = within(section as HTMLElement).getByRole('status');
          expect(empty).toHaveTextContent(emptyCopy[locale]);
          expect(empty.tagName).toBe('P');
          expect(empty).toHaveFocus();
          expect(document.activeElement).not.toBe(document.body);
          expect(section?.querySelector('a[href="/calendar"]')).not.toBeNull();
          expect(empty.parentElement).toHaveClass('min-h-27');
        });
      }
    }
  }

  it('a retry that returns items still focuses the panel', async () => {
    await failThenRetry('zh-CN', { absent: false, items: [release(0)] }, 'keyboard');
    expect(document.getElementById('home-upcoming-panel')).toHaveFocus();
    expect(screen.getByRole('heading', { level: 3, name: '发售0' })).toBeInTheDocument();
  });

  it('does not take focus when the user moved it elsewhere before the retry finished', async () => {
    fail(releasesState);
    renderHome();
    screen.getByRole('button', { name: '重试' }).focus();
    const target = document.querySelector<HTMLElement>(
      'header a[href="/calendar"], a[href="/series"]',
    );
    target?.focus();
    expect(target).toHaveFocus();
    update(() => ready(releasesState, { absent: false, items: [] }));
    expect(target).toHaveFocus();
    expect(screen.getByText(emptyCopy['zh-CN'])).toBeInTheDocument();
  });

  it('keeps the first-load rules: 0 items or NOT_FOUND render nothing', () => {
    ready(releasesState, { absent: false, items: [] });
    renderHome();
    expect(upcomingSection()).toBeNull();
  });

  it('keeps the first-load rule for NOT_FOUND', () => {
    ready(releasesState, { absent: true, items: [] });
    renderHome();
    expect(upcomingSection()).toBeNull();
  });

  it('keeps the empty state when a later request fails, and swaps to the list when items arrive', async () => {
    await failThenRetry('zh-CN', { absent: false, items: [] }, 'keyboard');
    const empty = screen.getByText(emptyCopy['zh-CN']);
    expect(empty).toHaveFocus();
    update(() => fail(releasesState));
    expect(screen.getByText(emptyCopy['zh-CN'])).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    update(() => ready(releasesState, { absent: false, items: [release(1)] }));
    expect(screen.queryByText(emptyCopy['zh-CN'])).toBeNull();
    expect(document.getElementById('home-upcoming-panel')).toHaveFocus();
  });

  it('forgets the error after leaving the page: coming back with 0 items renders nothing', async () => {
    await failThenRetry('zh-CN', { absent: false, items: [] }, 'mouse');
    expect(upcomingSection()).not.toBeNull();
    cleanup();
    renderHome();
    expect(upcomingSection()).toBeNull();
  });
});
