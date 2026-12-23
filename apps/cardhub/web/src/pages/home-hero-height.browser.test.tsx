import '../styles/globals.css';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { commands } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { t } from '@repo/shared';
import { rootStore } from '../stores/root-store';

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

function queryState(): QueryState {
  return {
    data: { items: [] },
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

const heroState = queryState();
const latestState = queryState();
const categoriesState = queryState();
const releasesState = { ...queryState(), data: { absent: true, items: [] } };
const newsState = { ...queryState(), data: { items: [], nextCursor: null } };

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
        useQuery: (input?: Record<string, unknown>) =>
          typeof input?.releasedOnOrBefore === 'string' ? heroState : latestState,
      },
    },
    categories: { list: { useQuery: () => categoriesState } },
    news: { list: { useQuery: () => newsState } },
    notifications: {
      unreadCount: { useQuery: () => ({ data: undefined, isError: false, isLoading: false }) },
    },
  },
}));

vi.mock('../lib/releases-list', () => ({
  useReleasesList: () => releasesState,
}));

import { HomePage } from './home';

declare module 'vitest/browser' {
  interface BrowserCommands {
    setViewport: (width: number, height: number) => Promise<void>;
  }
}

function setLoading(state: QueryState) {
  Object.assign(state, { data: undefined, isLoading: true, isPending: true, isFetching: true });
}
function setError(state: QueryState) {
  Object.assign(state, {
    data: undefined,
    isLoading: false,
    isPending: false,
    isFetching: false,
    isError: true,
    error: { message: 'x' },
    errorUpdateCount: 1,
  });
}

const locales = ['zh-CN', 'en-US'] as const;
const widths = [375, 1440] as const;

function series(title: string, description: string | null) {
  return {
    slug: 'hero-set',
    title,
    description,
    coverUrl: null,
    cardCount: 12,
    releaseDate: '2024-03-15',
  };
}

const longZh = '宝可梦卡牌游戏 朱紫系列 补充包 长标题测试用的很长很长的系列名称 第三行第四行';
const longEn =
  'Pokemon Trading Card Game Scarlet and Violet Series Booster Pack With A Very Long English Series Title';

function renderHome() {
  render(
    <MemoryRouter>
      <HomePage />
    </MemoryRouter>,
  );
}

/** The hero's right-hand panel: the element that holds skeleton, card, empty or error. */
function heroPanel(): HTMLElement {
  const section = document.querySelector('h1')?.closest('section');
  const panel = section?.querySelector<HTMLElement>(':scope > div[tabindex="-1"]');
  if (!panel?.firstElementChild) throw new Error('hero panel missing');
  return panel;
}

function categoriesY(): number {
  const node = document.querySelector('section[aria-labelledby="home-categories-title"]');
  if (!node) throw new Error('categories missing');
  return node.getBoundingClientRect().top + window.scrollY;
}

afterEach(() => cleanup());

describe.each(locales)('CH-262 §3-2 hero right side keeps one height (%s)', (locale) => {
  beforeEach(() => {
    rootStore.locale.setLocale(locale);
    rootStore.session.signOut();
    for (const s of [heroState, latestState, categoriesState]) Object.assign(s, queryState());
  });

  for (const width of widths) {
    it(
      String(width) + ': skeleton, card variants, empty and error have the same height',
      async () => {
        await commands.setViewport(width, 900);
        setLoading(heroState);
        setLoading(latestState);
        renderHome();
        const skeleton = heroPanel().getBoundingClientRect().height;
        cleanup();

        const heights: Record<string, number> = { skeleton };
        const variants: Array<[string, string, string | null]> = [
          ['staging', locale === 'zh-CN' ? '朱紫 强化扩张包 151' : 'Scarlet & Violet 151', 'desc'],
          ['noDescription', locale === 'zh-CN' ? '朱紫 151' : 'Scarlet & Violet 151', null],
          ['longTitle', locale === 'zh-CN' ? longZh : longEn, 'desc'],
        ];
        for (const [name, title, description] of variants) {
          Object.assign(heroState, queryState(), { data: { items: [series(title, description)] } });
          Object.assign(latestState, queryState());
          renderHome();
          heights[name] = heroPanel().getBoundingClientRect().height;
          cleanup();
        }

        Object.assign(heroState, queryState());
        renderHome();
        heights.empty = heroPanel().getBoundingClientRect().height;
        expect(screen.getByText(t(locale, 'home.hero.empty'))).toBeInTheDocument();
        cleanup();

        setError(heroState);
        renderHome();
        heights.error = heroPanel().getBoundingClientRect().height;
        expect(screen.getByText(t(locale, 'home.hero.loadFailed'))).toBeInTheDocument();
        cleanup();

        for (const [name, h] of Object.entries(heights)) {
          expect(Math.abs(h - skeleton), name + ' ' + JSON.stringify(heights)).toBeLessThanOrEqual(
            0.5,
          );
        }
        const expected = width === 375 ? 380.5 : 532.2;
        expect(Math.abs(skeleton - expected), JSON.stringify(heights)).toBeLessThanOrEqual(1);
      },
    );

    it(
      String(width) + ': the categories block does not move when the skeleton becomes a card',
      async () => {
        await commands.setViewport(width, 900);
        setLoading(heroState);
        setLoading(latestState);
        renderHome();
        const before = categoriesY();
        cleanup();
        Object.assign(heroState, queryState(), {
          data: { items: [series(locale === 'zh-CN' ? longZh : longEn, 'desc')] },
        });
        Object.assign(latestState, queryState());
        renderHome();
        expect(heroPanel().querySelector('a[href^="/series/"]')).not.toBeNull();
        expect(Math.abs(categoriesY() - before)).toBeLessThanOrEqual(0.5);
      },
    );
  }
});
