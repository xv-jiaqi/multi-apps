import { APP_ERROR_CODES } from '@repo/shared';
import type * as Shared from '@repo/shared';
import { Profiler, useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryRouter,
  MemoryRouter,
  RouterProvider,
  useLocation,
  useNavigate,
} from 'react-router';
import type * as CardPickerModule from '../components/card-picker';
import type { CardPickerItem } from '../components/card-picker';
import { rootStore } from '../stores/root-store';
import { SelectField, TradePublishPage } from './trade-publish';

if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = vi.fn();
}
if (!HTMLElement.prototype.hasPointerCapture) {
  HTMLElement.prototype.hasPointerCapture = vi.fn();
}
if (!HTMLElement.prototype.releasePointerCapture) {
  HTMLElement.prototype.releasePointerCapture = vi.fn();
}
if (typeof ResizeObserver === 'undefined') {
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverMock);
}

const publishHarness = vi.hoisted(() => ({
  mutate: vi.fn(),
  onError: undefined as
    | ((error: { message: string; data?: { code?: string; appCode?: string } }) => void)
    | undefined,
}));

const searchHarness = vi.hoisted(() => ({
  results: [] as Array<{
    id: string;
    slug: string;
    name: string;
    rarity: string;
    imageUrl: string | null;
    seriesSlug: string;
    seriesTitle: string;
    parallelName: string | null;
    isParallel: boolean;
  }>,
}));

const cardNames = vi.hoisted<Record<string, string>>(() => ({
  'aurora-knight': '极光骑士',
  'frost-mage': '霜法师',
}));

type PrefillOutcome = { kind: 'ok' } | { kind: 'pending' } | { kind: 'error'; code: string };

interface PrefillQueryState {
  status: 'success' | 'error' | 'pending';
  fetching: boolean;
  errorCode: string | null;
  errorUpdateCount: number;
  dataUpdatedAt: number;
}

/**
 * Stands in for the cards.bySlug query cache: one state per slug, outcome set by the test,
 * refetch() moves a slug to a pending retry and settle() resolves it with the current outcome.
 */
const prefillHarness = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const outcomes = new Map<string, PrefillOutcome>();
  const states = new Map<string, PrefillQueryState>();
  const idle: PrefillQueryState = {
    status: 'pending',
    fetching: false,
    errorCode: null,
    errorUpdateCount: 0,
    dataUpdatedAt: 0,
  };
  const emit = () => listeners.forEach((listener) => listener());
  function resolve(slug: string, previous: PrefillQueryState | undefined): PrefillQueryState {
    const outcome = outcomes.get(slug) ?? { kind: 'ok' };
    const errorUpdateCount = previous?.errorUpdateCount ?? 0;
    if (outcome.kind === 'pending') {
      return {
        status: 'pending',
        fetching: true,
        errorCode: null,
        errorUpdateCount,
        dataUpdatedAt: 0,
      };
    }
    if (outcome.kind === 'error') {
      return {
        status: 'error',
        fetching: false,
        errorCode: outcome.code,
        errorUpdateCount: errorUpdateCount + 1,
        dataUpdatedAt: 0,
      };
    }
    return {
      status: 'success',
      fetching: false,
      errorCode: null,
      errorUpdateCount,
      dataUpdatedAt: 1,
    };
  }
  function read(slug: string): PrefillQueryState {
    const known = states.get(slug);
    if (known) return known;
    const created = resolve(slug, undefined);
    states.set(slug, created);
    return created;
  }
  return {
    idle,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read,
    setOutcome(slug: string, outcome: PrefillOutcome) {
      outcomes.set(slug, outcome);
    },
    refetch(slug: string) {
      const previous = read(slug);
      states.set(slug, {
        status: 'pending',
        fetching: true,
        errorCode: null,
        errorUpdateCount: previous.errorUpdateCount,
        dataUpdatedAt: 0,
      });
      emit();
    },
    settle(slug: string) {
      states.set(slug, resolve(slug, states.get(slug)));
      emit();
    },
    reset() {
      outcomes.clear();
      states.clear();
    },
  };
});

const schemaHarness = vi.hoisted(() => ({
  failOn: null as null | 'condition' | 'language' | 'currency',
}));

vi.mock('@repo/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof Shared>();
  return {
    ...actual,
    listingPublishInput: {
      safeParse: (input: unknown) => {
        const field = schemaHarness.failOn;
        if (!field) return actual.listingPublishInput.safeParse(input);
        return {
          success: false,
          error: {
            issues: [{ code: 'invalid_value', path: [field], message: 'Invalid option' }],
          },
        };
      },
    },
  };
});

vi.mock('../lib/trpc', () => ({
  clearActiveQueryClient: vi.fn(),
  trpc: {
    useUtils: () => ({
      listings: {
        list: { invalidate: vi.fn() },
        byCard: { invalidate: vi.fn() },
      },
    }),
    search: {
      global: {
        useQuery: () => ({
          data: undefined,
          isFetching: false,
          isError: false,
          isSuccess: false,
          refetch: vi.fn(),
        }),
      },
    },
    cards: {
      bySlug: {
        useQuery: (input: { slug: string }, options?: { enabled?: boolean }) => {
          const enabled = Boolean(options?.enabled && input.slug);
          const state = useSyncExternalStore(prefillHarness.subscribe, () =>
            enabled ? prefillHarness.read(input.slug) : prefillHarness.idle,
          );
          return {
            data:
              enabled && state.status === 'success'
                ? {
                    slug: input.slug,
                    name: cardNames[input.slug] ?? '极光骑士',
                    rarity: 'rare',
                    imageUrl: null,
                    seriesSlug: 'starter',
                    seriesTitle: '启程',
                  }
                : undefined,
            error:
              state.status === 'error'
                ? { message: 'query failed', data: { code: state.errorCode } }
                : null,
            isError: state.status === 'error',
            isPending: state.status !== 'success',
            isLoading: state.status === 'pending' && state.fetching,
            isFetching: state.fetching,
            errorUpdateCount: state.errorUpdateCount,
            dataUpdatedAt: state.dataUpdatedAt,
            refetch: () => {
              prefillHarness.refetch(input.slug);
              return Promise.resolve();
            },
          };
        },
      },
      search: {
        useQuery: (_input: unknown, options?: { enabled?: boolean }) => ({
          data: options?.enabled ? { results: searchHarness.results } : undefined,
          isLoading: false,
          isFetching: false,
          isError: false,
          refetch: vi.fn(),
        }),
      },
    },
    listings: {
      publish: {
        useMutation: (options?: {
          onError?: (error: {
            message: string;
            data?: { code?: string; appCode?: string };
          }) => void;
        }) => {
          publishHarness.onError = options?.onError;
          return { mutate: publishHarness.mutate, isPending: false };
        },
      },
    },
  },
}));

/**
 * Keeps the real CardPicker and records the onValueChange it was last rendered with, so a test can
 * send the null that the Combobox clear button or Escape sends (CH-259 10-17).
 */
const pickerHarness = vi.hoisted(() => ({
  lastOnValueChange: null as ((card: CardPickerItem | null) => void) | null,
}));

vi.mock('../components/card-picker', async (importOriginal) => {
  const actual = await importOriginal<typeof CardPickerModule>();
  const { createElement } = await import('react');
  return {
    ...actual,
    CardPicker: (props: Parameters<typeof actual.CardPicker>[0]) => {
      pickerHarness.lastOnValueChange = props.onValueChange;
      return createElement(actual.CardPicker, props);
    },
  };
});

describe('TradePublishPage', () => {
  beforeEach(() => {
    schemaHarness.failOn = null;
    searchHarness.results = [];
    prefillHarness.reset();
    publishHarness.mutate.mockClear();
    rootStore.locale.setLocale('zh-CN');
    rootStore.session.signIn('token', { id: 'u1', username: 'alice', role: 'user' });
  });

  it('replaces the form when the account is banned', () => {
    rootStore.session.signIn('token', {
      id: 'u1',
      username: 'alice',
      role: 'user',
      bannedAt: '2026-10-27T00:00:00.000Z',
    });
    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    expect(screen.getByText('你的账号已被封禁，不能发布交易意向。')).not.toHaveAttribute(
      'role',
      'alert',
    );
    expect(screen.getByRole('link', { name: '返回交易板' })).toHaveAttribute('href', '/trade');
    expect(screen.queryByRole('button', { name: '发布意向' })).not.toBeInTheDocument();
  });

  it('uses a real newline in the image placeholder and field errors for an empty contact', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );

    const images = screen.getByRole('textbox', { name: /实物图链接/ });
    expect(images).toHaveProperty('placeholder', 'https://...\nhttps://...');
    expect(images.getAttribute('placeholder')).not.toContain('\\n');

    const contact = screen.getByRole('textbox', { name: /联系方式/ });
    expect(contact).not.toBeRequired();
    expect(contact.closest('form')).toHaveAttribute('novalidate');

    await user.click(screen.getByRole('button', { name: '发布意向' }));
    expect(await screen.findByText('请选择一张卡牌')).toBeInTheDocument();
    expect(screen.getByText('联系方式需要 2–200 个字')).toBeInTheDocument();
    expect(document.getElementById('trade-card')).toHaveFocus();
  });

  it('describes the note field with the contact hint in both languages (CH-250 §2-13)', () => {
    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    const note = screen.getByRole('textbox', { name: '备注（可选，最多 500 字）' });
    expect(note).toHaveAccessibleDescription('联系方式请填在「联系方式」栏');
    const hint = document.getElementById('trade-note-hint');
    expect(hint).toHaveClass('text-xs', 'text-muted');
    expect(note.getAttribute('aria-describedby')).toBe('trade-note-hint');
    // Outside the <label>, so the field's name stays the label text.
    expect(note.closest('label')).not.toContainElement(hint);
    expect(note).toHaveAccessibleName('备注（可选，最多 500 字）');
  });

  it('shows the English note hint', () => {
    rootStore.locale.setLocale('en-US');
    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('textbox', { name: /^Notes/ })).toHaveAccessibleDescription(
      'Put contact details in the Contact info field',
    );
  });

  it('keeps the image link field name to its title and moves hint, error and preview out of the label (CH-250 §2-14)', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/trade/new?cardSlug=aurora-knight']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('极光骑士')).toBeInTheDocument();

    const images = screen.getByRole('textbox', { name: '实物图链接（可选）' });
    expect(images).toHaveAttribute('id', 'trade-image-urls');
    expect(images).toHaveAttribute('aria-describedby', 'trade-images-hint trade-images-error');
    expect(images).toHaveAccessibleDescription('每行一个 https 链接，最多 4 张');
    // The title is the only label; hint (and later error and preview) sit outside it.
    const title = screen.getByText('实物图链接（可选）').closest('label');
    expect(title).toHaveAttribute('for', 'trade-image-urls');
    expect(title?.textContent).toBe('实物图链接（可选）');
    expect(document.getElementById('trade-images-hint')).toHaveClass('text-xs', 'text-muted');
    expect(images.closest('label')).toBeNull();

    // Clicking the title still focuses the field.
    await user.click(screen.getByText('实物图链接（可选）'));
    expect(images).toHaveFocus();

    // Error state: the over-long link is reported through aria-describedby, not the name.
    fireEvent.change(images, {
      target: { value: `https://example.com/${'a'.repeat(2048)}` },
    });
    await user.type(screen.getByRole('textbox', { name: /联系方式/ }), 'wechat');
    await user.click(screen.getByRole('button', { name: '发布意向' }));
    const error = await screen.findByText(/2048/);
    expect(error).toHaveAttribute('id', 'trade-images-error');
    expect(error.closest('label')).toBeNull();
    expect(images).toHaveAttribute('aria-invalid', 'true');
    expect(images).toHaveAccessibleName('实物图链接（可选）');
    expect(images.getAttribute('aria-describedby')).toBe('trade-images-hint trade-images-error');
    const description = images.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(description.map((id) => document.getElementById(id)?.textContent)).toEqual([
      '每行一个 https 链接，最多 4 张',
      error.textContent,
    ]);
  });

  it('keeps the image link name free of the preview text and shows the English title only', async () => {
    const user = userEvent.setup();
    rootStore.locale.setLocale('en-US');
    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    const images = screen.getByRole('textbox', { name: /Photo links/i });
    await user.type(images, 'https://example.com/a.png');
    expect(screen.getByText('Photo preview')).toBeInTheDocument();
    expect(images.closest('label')).toBeNull();
    expect(images).toHaveAccessibleName('Photo links (optional)');
    expect(images).toHaveAccessibleDescription('One https link per line, up to 4');
  });

  it('keeps the variant note, price and contact field names to their titles (CH-250 §2-15)', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/trade/new?cardSlug=aurora-knight']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('极光骑士')).toBeInTheDocument();

    const variant = screen.getByRole('textbox', { name: '版本备注（可选）' });
    expect(variant).toHaveAttribute('id', 'trade-variant-note');
    expect(variant).toHaveAttribute('aria-describedby', 'trade-variant-note-count');
    const count = document.getElementById('trade-variant-note-count');
    expect(count).toHaveTextContent('0/40');
    expect(count).toHaveAttribute('aria-live', 'off');
    expect(count).toHaveClass('block', 'text-right', 'text-xs', 'text-muted');
    expect(count?.closest('label')).toBeNull();
    expect(variant.closest('label')).toBeNull();
    expect(variant).toHaveAccessibleName('版本备注（可选）');
    expect(variant).toHaveAccessibleDescription('0/40');
    const variantTitle = screen.getByText('版本备注（可选）').closest('label');
    expect(variantTitle).toHaveAttribute('for', 'trade-variant-note');
    expect(variantTitle?.textContent).toBe('版本备注（可选）');
    await user.click(screen.getByText('版本备注（可选）'));
    expect(variant).toHaveFocus();

    await user.type(variant, 'foil');
    expect(count).toHaveTextContent('4/40');
    expect(variant).toHaveAccessibleName('版本备注（可选）');
    expect(variant).toHaveAccessibleDescription('4/40');

    const price = screen.getByRole('textbox', { name: '价格（可空）' });
    expect(price).toHaveAttribute('id', 'trade-price');
    expect(price).not.toHaveAttribute('aria-describedby');
    expect(price.closest('label')).toBeNull();
    const priceTitle = screen.getByText('价格（可空）').closest('label');
    expect(priceTitle).toHaveAttribute('for', 'trade-price');
    expect(priceTitle?.textContent).toBe('价格（可空）');
    await user.click(screen.getByText('价格（可空）'));
    expect(price).toHaveFocus();

    const contact = screen.getByRole('textbox', { name: '联系方式（微信 / QQ / 邮箱…）' });
    expect(contact).toHaveAttribute('id', 'trade-contact');
    expect(contact.closest('label')).toBeNull();
    const contactTitle = screen.getByText('联系方式（微信 / QQ / 邮箱…）').closest('label');
    expect(contactTitle).toHaveAttribute('for', 'trade-contact');
    expect(contactTitle?.textContent).toBe('联系方式（微信 / QQ / 邮箱…）');

    fireEvent.change(price, { target: { value: 'abc' } });
    await user.type(contact, 'wechat');
    await user.click(screen.getByRole('button', { name: '发布意向' }));
    const priceError = await screen.findByText('请输入 0 到 9,999,999,999.99 之间的价格');
    expect(priceError).toHaveAttribute('id', 'trade-price-error');
    expect(priceError).toHaveClass('text-xs', 'text-danger');
    expect(priceError.closest('label')).toBeNull();
    expect(price).toHaveAttribute('aria-invalid', 'true');
    expect(price).toHaveAttribute('aria-describedby', 'trade-price-error');
    expect(price).toHaveAccessibleName('价格（可空）');
    expect(price).toHaveAccessibleDescription('请输入 0 到 9,999,999,999.99 之间的价格');

    await user.clear(contact);
    await user.click(screen.getByRole('button', { name: '发布意向' }));
    const contactError = await screen.findByText('联系方式需要 2–200 个字');
    expect(contactError).toHaveAttribute('id', 'trade-contact-error');
    expect(contactError).toHaveClass('text-xs', 'text-danger');
    expect(contactError.closest('label')).toBeNull();
    expect(contact).toHaveAttribute('aria-invalid', 'true');
    expect(contact).toHaveAttribute('aria-describedby', 'trade-contact-error');
    expect(contact).toHaveAccessibleName('联系方式（微信 / QQ / 邮箱…）');
    expect(contact).toHaveAccessibleDescription('联系方式需要 2–200 个字');
  });

  it('keeps the English titles of the variant note, price and contact fields free of the count and errors (CH-250 §2-15)', async () => {
    const user = userEvent.setup();
    rootStore.locale.setLocale('en-US');
    render(
      <MemoryRouter initialEntries={['/trade/new?cardSlug=aurora-knight']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('极光骑士')).toBeInTheDocument();

    const variant = screen.getByRole('textbox', { name: 'Edition note (optional)' });
    expect(variant).toHaveAttribute('id', 'trade-variant-note');
    const count = document.getElementById('trade-variant-note-count');
    expect(count).toHaveAttribute('aria-live', 'off');
    expect(variant).toHaveAccessibleName('Edition note (optional)');
    expect(variant).toHaveAccessibleDescription('0/40');
    expect(count?.closest('label')).toBeNull();

    const price = screen.getByRole('textbox', { name: 'Price (optional)' });
    const contact = screen.getByRole('textbox', { name: 'Contact info (WeChat / QQ / email…)' });
    fireEvent.change(price, { target: { value: 'abc' } });
    await user.click(screen.getByRole('button', { name: 'Post listing' }));
    const priceError = await screen.findByText('Enter a price between 0 and 9,999,999,999.99');
    expect(priceError).toHaveAttribute('id', 'trade-price-error');
    expect(priceError.closest('label')).toBeNull();
    expect(price).toHaveAccessibleName('Price (optional)');
    expect(price).toHaveAccessibleDescription('Enter a price between 0 and 9,999,999,999.99');

    const contactError = await screen.findByText('Contact must be 2–200 characters');
    expect(contactError).toHaveAttribute('id', 'trade-contact-error');
    expect(contactError.closest('label')).toBeNull();
    expect(contact).toHaveAccessibleName('Contact info (WeChat / QQ / email…)');
    expect(contact).toHaveAccessibleDescription('Contact must be 2–200 characters');
  });

  it('names the card picker from its title in search and error states (CH-250 §2-16)', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );

    const card = screen.getByRole('combobox', { name: '卡牌' });
    expect(card).toHaveAttribute('id', 'trade-card');
    expect(card).toHaveAccessibleName('卡牌');
    const title = document.getElementById('trade-card-label');
    expect(title).toHaveAttribute('for', 'trade-card');
    expect(title?.textContent).toBe('卡牌');
    await user.click(title!);
    expect(card).toHaveFocus();

    await user.click(screen.getByRole('button', { name: '发布意向' }));
    const error = await screen.findByText('请选择一张卡牌');
    expect(error).toHaveAttribute('id', 'trade-card-error');
    expect(card).toHaveAttribute('aria-invalid', 'true');
    expect(card).toHaveAttribute('aria-describedby', 'trade-card-error');
    expect(card).toHaveAccessibleName('卡牌');
    expect(card).toHaveAccessibleDescription('请选择一张卡牌');
    expect(card).toHaveFocus();
  });

  it('names the selected-card group after the title and keeps Change inside it (CH-250 §2-16)', async () => {
    render(
      <MemoryRouter initialEntries={['/trade/new?cardSlug=aurora-knight']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('极光骑士')).toBeInTheDocument();

    const group = screen.getByRole('group', { name: '卡牌' });
    expect(group).toHaveAttribute('aria-labelledby', 'trade-card-label');
    const change = screen.getByRole('button', { name: '更换' });
    expect(group).toContainElement(change);
    expect(screen.queryByRole('combobox', { name: '卡牌' })).not.toBeInTheDocument();
  });

  it('uses the English card title for the search box and the selected group (CH-250 §2-16)', async () => {
    const user = userEvent.setup();
    rootStore.locale.setLocale('en-US');
    const search = render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    const card = screen.getByRole('combobox', { name: 'Card' });
    expect(card).toHaveAttribute('id', 'trade-card');
    expect(card).toHaveAccessibleName('Card');
    await user.click(screen.getByText('Card'));
    expect(card).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Post listing' }));
    expect(await screen.findByText('Pick a card')).toBeInTheDocument();
    expect(card).toHaveAccessibleName('Card');
    expect(card).toHaveAccessibleDescription('Pick a card');
    search.unmount();

    render(
      <MemoryRouter initialEntries={['/trade/new?cardSlug=aurora-knight']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('极光骑士')).toBeInTheDocument();
    const group = screen.getByRole('group', { name: 'Card' });
    expect(group).toContainElement(screen.getByRole('button', { name: 'Change' }));
  });

  it('clears only the card error once a card is picked and keeps it cleared after Change (CH-250 §2-17)', async () => {
    const user = userEvent.setup();
    searchHarness.results = [
      {
        id: 'c1',
        slug: 'aurora-knight',
        name: '极光骑士',
        rarity: 'rare',
        imageUrl: null,
        seriesSlug: 'starter',
        seriesTitle: '启程',
        parallelName: null,
        isParallel: false,
      },
    ];
    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    await user.type(screen.getByRole('textbox', { name: /价格/ }), 'abc');
    await user.click(screen.getByRole('button', { name: '发布意向' }));
    expect(await screen.findByText('请选择一张卡牌')).toHaveAttribute('id', 'trade-card-error');
    expect(screen.getByText('联系方式需要 2–200 个字')).toBeInTheDocument();
    const priceError = document.getElementById('trade-price-error')?.textContent;
    expect(priceError).toBeTruthy();

    const picker = screen.getByRole('combobox', { name: '卡牌' });
    await user.type(picker, '极光');
    await user.click(await screen.findByRole('option', { name: /极光骑士/ }));

    expect(screen.queryByText('请选择一张卡牌')).not.toBeInTheDocument();
    expect(document.querySelector('#trade-card-error')).toBeNull();
    const group = screen.getByRole('group', { name: '卡牌' });
    expect(group).not.toHaveAttribute('aria-describedby');
    expect(group.querySelector('[aria-describedby="trade-card-error"]')).toBeNull();
    expect(screen.getByRole('button', { name: '更换' })).toHaveAttribute(
      'aria-describedby',
      'trade-card-selected',
    );
    expect(screen.getByText('联系方式需要 2–200 个字')).toBeInTheDocument();
    expect(document.getElementById('trade-price-error')?.textContent).toBe(priceError);

    await user.click(screen.getByRole('button', { name: '更换' }));
    const reopened = screen.getByRole('combobox', { name: '卡牌' });
    expect(screen.queryByText('请选择一张卡牌')).not.toBeInTheDocument();
    expect(document.querySelector('#trade-card-error')).toBeNull();
    expect(reopened).not.toHaveAttribute('aria-invalid', 'true');
    expect(reopened).not.toHaveAttribute('aria-describedby');
    expect(screen.getByText('联系方式需要 2–200 个字')).toBeInTheDocument();
  });

  describe('heading (CH-259 §2)', () => {
    function renderPage() {
      return render(
        <MemoryRouter initialEntries={['/trade/new']}>
          <TradePublishPage />
        </MemoryRouter>,
      );
    }

    it('renders the title as the only h1 for a signed-in user, in both languages', () => {
      const view = renderPage();
      expect(screen.getByRole('heading', { level: 1, name: '发布交易意向' })).toBeInTheDocument();
      expect(document.querySelectorAll('h1')).toHaveLength(1);
      expect(screen.queryAllByRole('heading', { level: 3 })).toHaveLength(0);
      view.unmount();

      rootStore.locale.setLocale('en-US');
      renderPage();
      expect(
        screen.getByRole('heading', { level: 1, name: 'Publish a listing' }),
      ).toBeInTheDocument();
      expect(document.querySelectorAll('h1')).toHaveLength(1);
    });

    it('keeps the visible h1 when the account is banned', () => {
      rootStore.session.signIn('token', {
        id: 'u1',
        username: 'alice',
        role: 'user',
        bannedAt: '2026-10-27T00:00:00.000Z',
      });
      renderPage();
      const heading = screen.getByRole('heading', { level: 1, name: '发布交易意向' });
      expect(heading).not.toHaveClass('sr-only');
      expect(document.querySelectorAll('h1')).toHaveLength(1);
    });

    it('shows a visible h1 between the breadcrumb and the login box when signed out, in both languages (CH-259 2-4, 259-33)', () => {
      rootStore.session.signOut();
      const view = renderPage();
      const heading = screen.getByRole('heading', { level: 1, name: '发布交易意向' });
      expect(heading).not.toHaveClass('sr-only');
      expect(heading).toHaveClass('font-semibold', 'tracking-tight', 'text-2xl');
      expect(heading).not.toHaveAttribute('tabindex');
      expect(document.querySelectorAll('h1')).toHaveLength(1);
      const login = screen.getByRole('link', { name: '登录后即可发布意向' });
      const breadcrumb = screen.getByRole('navigation', { name: '面包屑导航' });
      expect(
        breadcrumb.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        heading.compareDocumentPosition(login) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      view.unmount();

      rootStore.locale.setLocale('en-US');
      renderPage();
      const english = screen.getByRole('heading', { level: 1, name: 'Publish a listing' });
      expect(english).not.toHaveClass('sr-only');
      expect(document.querySelectorAll('h1')).toHaveLength(1);
    });

    it.each([
      ['signed in', () => undefined],
      ['signed out', () => rootStore.session.signOut()],
    ])(
      'follows an in-page language switch with <html lang> and the h1 when %s (CH-259 §5, 259-31)',
      (_state, arrange) => {
        arrange();
        renderPage();
        expect(document.documentElement.lang).toBe('zh-CN');
        act(() => rootStore.locale.setLocale('en-US'));
        expect(document.documentElement.lang).toBe('en-US');
        expect(
          screen.getByRole('heading', { level: 1, name: 'Publish a listing' }),
        ).toBeInTheDocument();
        act(() => rootStore.locale.setLocale('zh-CN'));
        expect(document.documentElement.lang).toBe('zh-CN');
        expect(screen.getByRole('heading', { level: 1, name: '发布交易意向' })).toBeInTheDocument();
      },
    );
  });

  describe('listing type radios (CH-259 §11)', () => {
    it('keeps a named radio group that the keyboard enters on the checked option and moves with arrows (259-32)', async () => {
      const user = userEvent.setup();
      render(
        <MemoryRouter initialEntries={['/trade/new']}>
          <TradePublishPage />
        </MemoryRouter>,
      );
      const group = screen.getByRole('group', { name: '意向类型' });
      const sell = within(group).getByRole('radio', { name: '想出（卖）' });
      const buy = within(group).getByRole('radio', { name: '想求（买）' });
      expect(sell).toBeChecked();
      expect(buy).not.toBeChecked();

      for (let i = 0; i < 40 && document.activeElement !== sell; i += 1) await user.tab();
      expect(sell).toHaveFocus();
      await user.keyboard('{ArrowRight}');
      expect(buy).toBeChecked();
      expect(buy).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveFocus();
    });
  });

  describe('focus after picking a card (CH-259 §3)', () => {
    const aurora = {
      id: 'c1',
      slug: 'aurora-knight',
      name: '极光骑士',
      rarity: 'rare',
      imageUrl: null,
      seriesSlug: 'starter',
      seriesTitle: '启程',
      parallelName: null,
      isParallel: false,
    };
    const frost = { ...aurora, id: 'c2', slug: 'frost-mage', name: '霜法师' };

    async function waitOneSecond() {
      vi.useFakeTimers();
      try {
        await act(async () => {
          vi.advanceTimersByTime(1000);
        });
      } finally {
        vi.useRealTimers();
      }
    }

    function HistoryControls() {
      const navigate = useNavigate();
      return (
        <div>
          <button type="button" onClick={() => navigate('/trade/new?cardSlug=aurora-knight')}>
            go-aurora
          </button>
          <button type="button" onClick={() => navigate('/trade/new?cardSlug=frost-mage')}>
            go-frost
          </button>
          <button type="button" onClick={() => navigate('/trade/new?cardSlug=missing-card')}>
            go-missing
          </button>
          <button type="button" onClick={() => navigate('/trade/new?cardSlug=broken-card')}>
            go-broken
          </button>
          <button type="button" onClick={() => navigate('/trade/new')}>
            go-none
          </button>
          <button type="button" onClick={() => navigate(-1)}>
            history-back
          </button>
          <button type="button" onClick={() => navigate(1)}>
            history-forward
          </button>
        </div>
      );
    }

    function renderPage(path = '/trade/new') {
      return render(
        <MemoryRouter initialEntries={[path]}>
          <TradePublishPage />
        </MemoryRouter>,
      );
    }

    it('moves focus to Change after a keyboard pick and keeps the ring visible', async () => {
      const user = userEvent.setup();
      searchHarness.results = [aurora];
      renderPage();
      const picker = screen.getByRole('combobox', { name: '卡牌' });
      for (let i = 0; i < 40 && document.activeElement !== picker; i += 1) await user.tab();
      expect(picker).toHaveFocus();
      await user.keyboard('极光');
      await screen.findByRole('option', { name: /极光骑士/ });
      await user.keyboard('{ArrowDown}{Enter}');

      const change = screen.getByRole('button', { name: '更换' });
      expect(change).toHaveFocus();
      expect(change).not.toHaveAttribute('data-pointer');
      expect(change).toHaveAccessibleDescription('极光骑士');
      expect(change).toHaveClass('scroll-mt-24');
    });

    it('moves focus to Change after a pointer pick, without the ring until a key is pressed', async () => {
      const user = userEvent.setup();
      searchHarness.results = [aurora];
      renderPage();
      await user.type(screen.getByRole('combobox', { name: '卡牌' }), '极光');
      await user.click(await screen.findByRole('option', { name: /极光骑士/ }));

      const change = screen.getByRole('button', { name: '更换' });
      expect(change).toHaveFocus();
      expect(change).toHaveAttribute('data-pointer');
      await user.keyboard('{Shift}');
      expect(change).toHaveFocus();
      expect(change).not.toHaveAttribute('data-pointer');
    });

    it('drops the pointer marker when the button loses focus', async () => {
      const user = userEvent.setup();
      searchHarness.results = [aurora];
      renderPage();
      await user.type(screen.getByRole('combobox', { name: '卡牌' }), '极光');
      await user.click(await screen.findByRole('option', { name: /极光骑士/ }));
      const change = screen.getByRole('button', { name: '更换' });
      expect(change).toHaveAttribute('data-pointer');
      await user.click(screen.getByRole('textbox', { name: /价格/ }));
      expect(change).not.toHaveAttribute('data-pointer');
    });

    it('does not take focus when the card comes from the cardSlug prefill', async () => {
      renderPage('/trade/new?cardSlug=aurora-knight');
      expect(await screen.findByRole('button', { name: '更换' })).not.toHaveFocus();
      expect(document.body).toHaveFocus();
    });

    it('returns to the search box on Change and to Change on the next pick', async () => {
      const user = userEvent.setup();
      searchHarness.results = [aurora];
      renderPage();
      await user.type(screen.getByRole('combobox', { name: '卡牌' }), '极光');
      await user.click(await screen.findByRole('option', { name: /极光骑士/ }));
      await user.click(screen.getByRole('button', { name: '更换' }));
      const picker = screen.getByRole('combobox', { name: '卡牌' });
      await waitFor(() => expect(picker).toHaveFocus());

      await user.type(picker, '极光');
      await user.click(await screen.findByRole('option', { name: /极光骑士/ }));
      expect(screen.getByRole('button', { name: '更换' })).toHaveFocus();
    });

    it('stays on the search box after Change when the card came from the cardSlug prefill', async () => {
      const user = userEvent.setup();
      searchHarness.results = [aurora, frost];
      renderPage('/trade/new?cardSlug=aurora-knight');
      await user.click(await screen.findByRole('button', { name: '更换' }));

      const picker = screen.getByRole('combobox', { name: '卡牌' });
      await waitFor(() => expect(picker).toHaveFocus());
      expect(screen.queryByRole('group', { name: '卡牌' })).not.toBeInTheDocument();
      await waitOneSecond();
      expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveFocus();
      expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();

      await user.type(screen.getByRole('combobox', { name: '卡牌' }), '霜');
      await user.click(await screen.findByRole('option', { name: /霜法师/ }));
      expect(screen.getByRole('button', { name: '更换' })).toHaveFocus();
      expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription('霜法师');
      expect(screen.queryByText('极光骑士')).not.toBeInTheDocument();
    });

    it('applies the prefill once per history entry, so Change works after back and forward', async () => {
      const user = userEvent.setup();
      render(
        <MemoryRouter initialEntries={['/trade/new?cardSlug=aurora-knight']}>
          <HistoryControls />
          <TradePublishPage />
        </MemoryRouter>,
      );
      expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
        '极光骑士',
      );

      await user.click(screen.getByRole('button', { name: 'go-frost' }));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription('霜法师'),
      );

      await user.click(screen.getByRole('button', { name: 'history-back' }));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        ),
      );
      await user.click(screen.getByRole('button', { name: '更换' }));
      const pickerOnA = screen.getByRole('combobox', { name: '卡牌' });
      await waitFor(() => expect(pickerOnA).toHaveFocus());
      await waitOneSecond();
      expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveFocus();
      expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'history-forward' }));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription('霜法师'),
      );
      await user.click(screen.getByRole('button', { name: '更换' }));
      const pickerOnB = screen.getByRole('combobox', { name: '卡牌' });
      await waitFor(() => expect(pickerOnB).toHaveFocus());
      await waitOneSecond();
      expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveFocus();
      expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
    });

    it('does not refill the prefill when Change was used before moving between entries', async () => {
      const user = userEvent.setup();
      render(
        <MemoryRouter initialEntries={['/trade/new?cardSlug=aurora-knight']}>
          <HistoryControls />
          <TradePublishPage />
        </MemoryRouter>,
      );
      await user.click(await screen.findByRole('button', { name: '更换' }));
      await waitFor(() => expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveFocus());

      await user.click(screen.getByRole('button', { name: 'go-frost' }));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription('霜法师'),
      );
      await user.click(screen.getByRole('button', { name: 'history-back' }));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        ),
      );
      await user.click(screen.getByRole('button', { name: '更换' }));
      const picker = screen.getByRole('combobox', { name: '卡牌' });
      await waitFor(() => expect(picker).toHaveFocus());
      await waitOneSecond();
      expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveFocus();
    });
    describe('prefill error states (CH-259 §10)', () => {
      const notFound: PrefillOutcome = { kind: 'error', code: 'NOT_FOUND' };
      const badRequest: PrefillOutcome = { kind: 'error', code: 'BAD_REQUEST' };
      const serverError: PrefillOutcome = { kind: 'error', code: 'INTERNAL_SERVER_ERROR' };
      const NOT_FOUND_TEXT = '找不到这张卡牌，请重新选择';
      const LOAD_FAILED_TEXT = '卡牌加载失败，服务暂时没有响应';

      function renderHistory(path: string, commits: string[] = []) {
        return render(
          <MemoryRouter initialEntries={[path]}>
            <HistoryControls />
            <Profiler
              id="page"
              onRender={() => {
                const searchBox = document.getElementById('trade-card') ? '[search-box]' : '';
                commits.push((document.body.textContent ?? '') + searchBox);
              }}
            >
              <TradePublishPage />
            </Profiler>
          </MemoryRouter>,
        );
      }

      async function pickFrost(user: ReturnType<typeof userEvent.setup>) {
        await user.type(screen.getByRole('combobox', { name: '卡牌' }), '霜');
        await user.click(await screen.findByRole('option', { name: /霜法师/ }));
      }

      // The page also has the pick status (3-9), so the skeleton status is found by its text.
      function loadingStatuses() {
        return screen.queryAllByRole('status').filter((node) => node.textContent === '加载中…');
      }

      it('shows the not-found alert with a usable search box and no retry for NOT_FOUND', async () => {
        const user = userEvent.setup();
        prefillHarness.setOutcome('missing-card', notFound);
        searchHarness.results = [frost];
        renderPage('/trade/new?cardSlug=missing-card');

        const alert = screen.getByText(NOT_FOUND_TEXT);
        expect(alert).toHaveAttribute('role', 'alert');
        expect(alert).toHaveAttribute('id', 'trade-card-prefill-error');
        expect(screen.queryByRole('button', { name: /重试/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
        const picker = screen.getByRole('combobox', { name: '卡牌' });
        expect(picker).toHaveAccessibleDescription(NOT_FOUND_TEXT);
        expect(picker).not.toHaveAttribute('aria-invalid', 'true');

        await pickFrost(user);
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription('霜法师');
        expect(screen.queryByText(NOT_FOUND_TEXT)).not.toBeInTheDocument();
      });

      it('treats BAD_REQUEST like not found and offers no retry', () => {
        prefillHarness.setOutcome('missing-card', badRequest);
        renderPage('/trade/new?cardSlug=missing-card');
        expect(screen.getByText(NOT_FOUND_TEXT)).toHaveAttribute('role', 'alert');
        expect(screen.queryByText(LOAD_FAILED_TEXT)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /重试/ })).not.toBeInTheDocument();
      });

      it('shows a separate load-failed alert with Retry for a server error and keeps search usable', async () => {
        const user = userEvent.setup();
        prefillHarness.setOutcome('broken-card', serverError);
        searchHarness.results = [frost];
        renderPage('/trade/new?cardSlug=broken-card');

        const alert = screen.getByText(LOAD_FAILED_TEXT);
        expect(alert).toHaveAttribute('role', 'alert');
        expect(screen.queryByText(NOT_FOUND_TEXT)).not.toBeInTheDocument();
        const retry = screen.getByRole('button', { name: '重试' });
        expect(alert).not.toContainElement(retry);
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();

        await pickFrost(user);
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription('霜法师');
        expect(screen.queryByText(LOAD_FAILED_TEXT)).not.toBeInTheDocument();
      });

      it('treats an error without a known code as a load failure', () => {
        prefillHarness.setOutcome('broken-card', { kind: 'error', code: 'TIMEOUT' });
        renderPage('/trade/new?cardSlug=broken-card');
        expect(screen.getByText(LOAD_FAILED_TEXT)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
      });

      it('shows an aria-busy skeleton with a status message while the card loads', () => {
        prefillHarness.setOutcome('slow-card', { kind: 'pending' });
        renderPage('/trade/new?cardSlug=slow-card');
        expect(loadingStatuses()).toHaveLength(1);
        expect(document.querySelector('[aria-busy="true"]')).toContainElement(
          loadingStatuses()[0] ?? null,
        );
        expect(screen.queryByRole('combobox', { name: '卡牌' })).not.toBeInTheDocument();

        prefillHarness.setOutcome('slow-card', { kind: 'ok' });
        act(() => prefillHarness.settle('slow-card'));
        expect(screen.getByRole('button', { name: '更换' })).toBeInTheDocument();
        expect(loadingStatuses()).toHaveLength(0);
      });

      it('keeps the error bar and search box while Retry fails again, then announces it anew', async () => {
        const user = userEvent.setup();
        prefillHarness.setOutcome('broken-card', serverError);
        renderPage('/trade/new?cardSlug=broken-card');
        const firstAlert = screen.getByText(LOAD_FAILED_TEXT);

        await user.click(screen.getByRole('button', { name: '重试' }));
        const retrying = screen.getByRole('button', { name: '重试中…' });
        expect(retrying).toHaveAttribute('aria-disabled', 'true');
        expect(retrying).toHaveAttribute('aria-busy', 'true');
        expect(retrying).not.toBeDisabled();
        expect(screen.getByText(LOAD_FAILED_TEXT)).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
        expect(loadingStatuses()).toHaveLength(0);

        act(() => prefillHarness.settle('broken-card'));
        const again = screen.getByRole('button', { name: '重试' });
        expect(again).toBe(retrying);
        expect(again).toHaveFocus();
        expect(again).not.toHaveAttribute('aria-disabled');
        expect(screen.getByText(LOAD_FAILED_TEXT)).not.toBe(firstAlert);
        expect(screen.getByText(LOAD_FAILED_TEXT)).toHaveAttribute('role', 'alert');
      });

      it('prefills and moves focus to Change when Retry succeeds, without refilling after Change', async () => {
        const user = userEvent.setup();
        prefillHarness.setOutcome('broken-card', serverError);
        renderPage('/trade/new?cardSlug=broken-card');
        await user.click(screen.getByRole('button', { name: '重试' }));
        prefillHarness.setOutcome('broken-card', { kind: 'ok' });
        act(() => prefillHarness.settle('broken-card'));

        const change = screen.getByRole('button', { name: '更换' });
        expect(change).toHaveAccessibleDescription('极光骑士');
        expect(change).toHaveFocus();
        expect(screen.queryByText(LOAD_FAILED_TEXT)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /重试/ })).not.toBeInTheDocument();

        await user.click(change);
        await waitFor(() => expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveFocus());
        await waitOneSecond();
        expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveFocus();
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
      });

      it('does not overwrite a card picked by hand when a late Retry succeeds', async () => {
        const user = userEvent.setup();
        searchHarness.results = [frost];
        prefillHarness.setOutcome('broken-card', serverError);
        renderPage('/trade/new?cardSlug=broken-card');
        await user.click(screen.getByRole('button', { name: '重试' }));
        await pickFrost(user);
        expect(screen.getByRole('button', { name: '更换' })).toHaveFocus();

        prefillHarness.setOutcome('broken-card', { kind: 'ok' });
        act(() => prefillHarness.settle('broken-card'));
        const change = screen.getByRole('button', { name: '更换' });
        expect(change).toHaveAccessibleDescription('霜法师');
        expect(change).toHaveFocus();
        expect(screen.queryByText('极光骑士')).not.toBeInTheDocument();
        expect(screen.queryByText(LOAD_FAILED_TEXT)).not.toBeInTheDocument();
      });

      it('shows what the address says at every step of A (ok) -> B (404) -> back -> forward', async () => {
        const user = userEvent.setup();
        prefillHarness.setOutcome('missing-card', notFound);
        const commits: string[] = [];
        renderHistory('/trade/new?cardSlug=aurora-knight', commits);
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        await user.type(screen.getByRole('textbox', { name: /价格/ }), '12');

        commits.length = 0;
        await user.click(screen.getByRole('button', { name: 'go-missing' }));
        expect(commits.length).toBeGreaterThan(0);
        expect(commits.some((text) => text.includes('极光骑士'))).toBe(false);
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
        expect(screen.getByText(NOT_FOUND_TEXT)).toHaveAttribute('role', 'alert');
        expect(screen.getByRole('textbox', { name: /价格/ })).toHaveValue('12');

        await user.click(screen.getByRole('button', { name: 'history-back' }));
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        expect(screen.queryByText(NOT_FOUND_TEXT)).not.toBeInTheDocument();

        commits.length = 0;
        await user.click(screen.getByRole('button', { name: 'history-forward' }));
        expect(commits.length).toBeGreaterThan(0);
        expect(commits.some((text) => text.includes('极光骑士'))).toBe(false);
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
        expect(screen.getByText(NOT_FOUND_TEXT)).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: /价格/ })).toHaveValue('12');

        await user.click(screen.getByRole('button', { name: 'history-back' }));
        await user.click(await screen.findByRole('button', { name: '更换' }));
        await waitFor(() => expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveFocus());
        await waitOneSecond();
        expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveFocus();
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
      });

      it('swaps the card for the load-failed bar and back across A (ok) -> B (500) -> back -> forward', async () => {
        const user = userEvent.setup();
        prefillHarness.setOutcome('broken-card', serverError);
        const commits: string[] = [];
        renderHistory('/trade/new?cardSlug=aurora-knight', commits);
        await screen.findByRole('button', { name: '更换' });

        commits.length = 0;
        await user.click(screen.getByRole('button', { name: 'go-broken' }));
        expect(commits.some((text) => text.includes('极光骑士'))).toBe(false);
        expect(screen.getByText(LOAD_FAILED_TEXT)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'history-back' }));
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        expect(screen.queryByText(LOAD_FAILED_TEXT)).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: '更换' })).not.toHaveFocus();

        await user.click(screen.getByRole('button', { name: 'history-forward' }));
        expect(screen.getByText(LOAD_FAILED_TEXT)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
      });

      it('clears the prefilled card on an entry without cardSlug but keeps a hand-picked one (CH-259 10-2)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [frost];
        const commits: string[] = [];
        renderHistory('/trade/new?cardSlug=aurora-knight', commits);
        await screen.findByRole('button', { name: '更换' });
        commits.length = 0;
        await user.click(screen.getByRole('button', { name: 'go-none' }));
        expect(commits.some((text) => text.includes('极光骑士'))).toBe(false);
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: '卡牌' })).toBeInTheDocument();

        await pickFrost(user);
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription('霜法师');
        await user.click(screen.getByRole('button', { name: 'history-back' }));
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        commits.length = 0;
        await user.click(screen.getByRole('button', { name: 'history-forward' }));
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription('霜法师');
        expect(commits.every((text) => text.includes('霜法师'))).toBe(true);
        expect(commits.some((text) => text.includes('[search-box]'))).toBe(false);
      });

      it('restores a hand-picked card and the typed fields when coming back to its entry (259-25)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [frost];
        prefillHarness.setOutcome('missing-card', notFound);
        prefillHarness.setOutcome('broken-card', serverError);
        const commits: string[] = [];
        renderHistory('/trade/new', commits);
        await pickFrost(user);
        fireEvent.change(screen.getByRole('textbox', { name: /联系方式/ }), {
          target: { value: '微信 abc123' },
        });

        for (const destination of ['go-aurora', 'go-missing', 'go-broken']) {
          await user.click(screen.getByRole('button', { name: destination }));
          await screen.findByText(
            destination === 'go-aurora'
              ? '极光骑士'
              : destination === 'go-missing'
                ? NOT_FOUND_TEXT
                : LOAD_FAILED_TEXT,
          );
          commits.length = 0;
          await user.click(screen.getByRole('button', { name: 'history-back' }));
          expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
            '霜法师',
          );
          expect(screen.getByRole('textbox', { name: /联系方式/ })).toHaveValue('微信 abc123');
          expect(commits.every((text) => text.includes('霜法师'))).toBe(true);
          expect(commits.some((text) => text.includes('[search-box]'))).toBe(false);
          expect(commits.some((text) => text.includes('极光骑士'))).toBe(false);
          expect(commits.some((text) => text.includes(NOT_FOUND_TEXT))).toBe(false);
          expect(commits.some((text) => text.includes(LOAD_FAILED_TEXT))).toBe(false);
          await user.click(screen.getByRole('button', { name: 'history-forward' }));
          expect(screen.queryByText('霜法师')).not.toBeInTheDocument();
          await user.click(screen.getByRole('button', { name: 'history-back' }));
        }
      });

      it('keeps a card picked over a prefill when the prefilled entry is revisited (259-25)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [frost];
        prefillHarness.setOutcome('missing-card', notFound);
        const commits: string[] = [];
        renderHistory('/trade/new?cardSlug=aurora-knight', commits);
        await user.click(await screen.findByRole('button', { name: '更换' }));
        await pickFrost(user);
        await user.click(screen.getByRole('button', { name: 'go-missing' }));
        await screen.findByText(NOT_FOUND_TEXT);
        commits.length = 0;
        await user.click(screen.getByRole('button', { name: 'history-back' }));
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '霜法师',
        );
        await waitOneSecond();
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription('霜法师');
        expect(commits.some((text) => text.includes('极光骑士'))).toBe(false);
      });

      it('shows an empty search box after Change was used and the entry is revisited (259-25)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [frost];
        prefillHarness.setOutcome('missing-card', notFound);
        renderHistory('/trade/new');
        await pickFrost(user);
        await user.click(screen.getByRole('button', { name: '更换' }));
        expect(await screen.findByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'go-missing' }));
        await screen.findByText(NOT_FOUND_TEXT);
        await user.click(screen.getByRole('button', { name: 'history-back' }));
        expect(await screen.findByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
        expect(screen.queryByText('霜法师')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
      });

      it('does not carry a prefilled card to an entry without cardSlug, and shows it again on forward (259-26)', async () => {
        const user = userEvent.setup();
        renderHistory('/trade/new');
        await user.click(screen.getByRole('button', { name: 'go-aurora' }));
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        await user.click(screen.getByRole('button', { name: 'history-back' }));
        expect(await screen.findByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'history-forward' }));
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        await user.click(screen.getByRole('button', { name: '更换' }));
        await waitOneSecond();
        expect(screen.getByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
      });

      it('draws the hand-picked card of the target entry during the navigation window without a search box or skeleton (10-2)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [frost];
        prefillHarness.setOutcome('missing-card', notFound);
        const router = createMemoryRouter([{ path: '/trade/new', element: <TradePublishPage /> }], {
          initialEntries: ['/trade/new'],
        });
        render(<RouterProvider router={router} />);
        await pickFrost(user);
        await act(async () => {
          await router.navigate('/trade/new?cardSlug=missing-card');
        });
        expect(await screen.findByText(NOT_FOUND_TEXT)).toBeInTheDocument();

        const previousActEnvironment: unknown = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
        Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
        try {
          const before = router.state.location.key;
          void router.navigate(-1);
          for (let i = 0; i < 50 && router.state.location.key === before; i += 1) {
            await Promise.resolve();
          }
          for (let i = 0; i < 10; i += 1) await Promise.resolve();
          expect(router.state.location.search).toBe('');
          expect(screen.queryByRole('combobox', { name: '卡牌' })).not.toBeInTheDocument();
          expect(loadingStatuses()).toHaveLength(0);
          expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription(
            '霜法师',
          );
        } finally {
          Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousActEnvironment);
        }
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '霜法师',
        );
      });

      it('does not submit with the previous entry card and keeps Publish enabled', async () => {
        const user = userEvent.setup();
        prefillHarness.setOutcome('missing-card', notFound);
        renderHistory('/trade/new?cardSlug=aurora-knight');
        await screen.findByRole('button', { name: '更换' });
        await user.click(screen.getByRole('button', { name: 'go-missing' }));
        await user.type(screen.getByRole('textbox', { name: /联系方式/ }), '微信 abc123');

        const publish = screen.getByRole('button', { name: '发布意向' });
        expect(publish).not.toBeDisabled();
        await user.click(publish);
        expect(publishHarness.mutate).not.toHaveBeenCalled();
        expect(screen.getByText('请选择一张卡牌')).toBeInTheDocument();
        expect(screen.getByText(NOT_FOUND_TEXT)).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveFocus();
      });

      it('clears the card-required error when the first prefill arrives and keeps the other field errors (CH-259 10-10)', async () => {
        const user = userEvent.setup();
        prefillHarness.setOutcome('slow-card', { kind: 'pending' });
        renderPage('/trade/new?cardSlug=slow-card');
        await user.type(screen.getByRole('textbox', { name: /价格/ }), 'abc');
        await user.click(screen.getByRole('button', { name: '发布意向' }));
        expect(await screen.findByText('请选择一张卡牌')).toHaveAttribute('id', 'trade-card-error');
        const priceError = document.getElementById('trade-price-error')?.textContent;
        expect(priceError).toBeTruthy();
        const contactError = screen.getByText('联系方式需要 2–200 个字');
        expect(contactError).toBeInTheDocument();

        prefillHarness.setOutcome('slow-card', { kind: 'ok' });
        act(() => prefillHarness.settle('slow-card'));
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        expect(screen.queryByText('请选择一张卡牌')).not.toBeInTheDocument();
        expect(document.querySelector('#trade-card-error')).toBeNull();
        expect(document.getElementById('trade-price-error')?.textContent).toBe(priceError);
        expect(screen.getByText('联系方式需要 2–200 个字')).toBeInTheDocument();
      });

      it('clears the card-required error when Retry succeeds after a 500 and keeps the other field errors (CH-259 10-10)', async () => {
        const user = userEvent.setup();
        prefillHarness.setOutcome('broken-card', serverError);
        renderPage('/trade/new?cardSlug=broken-card');
        expect(screen.getByText(LOAD_FAILED_TEXT)).toBeInTheDocument();
        await user.type(screen.getByRole('textbox', { name: /价格/ }), 'abc');
        await user.click(screen.getByRole('button', { name: '发布意向' }));
        expect(await screen.findByText('请选择一张卡牌')).toHaveAttribute('id', 'trade-card-error');
        const priceError = document.getElementById('trade-price-error')?.textContent;
        expect(priceError).toBeTruthy();
        expect(screen.getByText('联系方式需要 2–200 个字')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: '重试' }));
        prefillHarness.setOutcome('broken-card', { kind: 'ok' });
        act(() => prefillHarness.settle('broken-card'));
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        expect(screen.queryByText(LOAD_FAILED_TEXT)).not.toBeInTheDocument();
        expect(screen.queryByText('请选择一张卡牌')).not.toBeInTheDocument();
        expect(document.querySelector('#trade-card-error')).toBeNull();
        expect(document.getElementById('trade-price-error')?.textContent).toBe(priceError);
        expect(screen.getByText('联系方式需要 2–200 个字')).toBeInTheDocument();
      });

      it('clears the card-required error shown on the 404 entry when going back to A prefills again (CH-259 259-18)', async () => {
        const user = userEvent.setup();
        prefillHarness.setOutcome('missing-card', notFound);
        renderHistory('/trade/new?cardSlug=aurora-knight');
        await screen.findByRole('button', { name: '更换' });
        await user.click(screen.getByRole('button', { name: 'go-missing' }));
        expect(screen.getByText(NOT_FOUND_TEXT)).toBeInTheDocument();
        await user.type(screen.getByRole('textbox', { name: /价格/ }), 'abc');
        await user.click(screen.getByRole('button', { name: '发布意向' }));
        expect(await screen.findByText('请选择一张卡牌')).toHaveAttribute('id', 'trade-card-error');
        const priceError = document.getElementById('trade-price-error')?.textContent;
        expect(priceError).toBeTruthy();

        await user.click(screen.getByRole('button', { name: 'history-back' }));
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        expect(screen.queryByText(NOT_FOUND_TEXT)).not.toBeInTheDocument();
        expect(screen.queryByText('请选择一张卡牌')).not.toBeInTheDocument();
        expect(document.querySelector('#trade-card-error')).toBeNull();
        expect(document.getElementById('trade-price-error')?.textContent).toBe(priceError);
      });

      it('never shows the previous entry under the new address while the router transition is pending (CH-259 10-2)', async () => {
        prefillHarness.setOutcome('missing-card', notFound);
        prefillHarness.setOutcome('broken-card', serverError);
        const router = createMemoryRouter([{ path: '/trade/new', element: <TradePublishPage /> }], {
          initialEntries: ['/trade/new?cardSlug=aurora-knight'],
        });
        render(<RouterProvider router={router} />);
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );

        // The router commits each location inside startTransition. Outside act, React renders that
        // transition in a later task, so what the page shows once the address has changed and the
        // microtasks have run is what the browser paints for the new address.
        const previousActEnvironment: unknown = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
        Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
        async function shownRightAfter(to: string | number) {
          const before = router.state.location.key;
          void (typeof to === 'number' ? router.navigate(to) : router.navigate(to));
          for (let i = 0; i < 50 && router.state.location.key === before; i += 1) {
            await Promise.resolve();
          }
          for (let i = 0; i < 10; i += 1) await Promise.resolve();
          const shown = document.body.textContent ?? '';
          await new Promise((resolve) => setTimeout(resolve, 50));
          return { search: router.state.location.search, shown };
        }
        try {
          const toMissing = await shownRightAfter('/trade/new?cardSlug=missing-card');
          expect(toMissing.search).toBe('?cardSlug=missing-card');
          expect(toMissing.shown).not.toContain('极光骑士');
          expect(toMissing.shown).not.toContain('更换');
          expect(await screen.findByText(NOT_FOUND_TEXT)).toBeInTheDocument();

          const back = await shownRightAfter(-1);
          expect(back.search).toBe('?cardSlug=aurora-knight');
          expect(back.shown).not.toContain(NOT_FOUND_TEXT);
          expect(await screen.findByRole('button', { name: '更换' })).toBeInTheDocument();

          const forward = await shownRightAfter(1);
          expect(forward.search).toBe('?cardSlug=missing-card');
          expect(forward.shown).not.toContain('极光骑士');
          await screen.findByText(NOT_FOUND_TEXT);
          await shownRightAfter(-1);
          await screen.findByRole('button', { name: '更换' });

          const toBroken = await shownRightAfter('/trade/new?cardSlug=broken-card');
          expect(toBroken.shown).not.toContain('极光骑士');
          expect(await screen.findByText(LOAD_FAILED_TEXT)).toBeInTheDocument();

          const toFrost = await shownRightAfter('/trade/new?cardSlug=frost-mage');
          expect(toFrost.shown).not.toContain(LOAD_FAILED_TEXT);
          expect(await screen.findByText('霜法师')).toBeInTheDocument();

          const toNone = await shownRightAfter('/trade/new');
          expect(toNone.search).toBe('');
          expect(toNone.shown).not.toContain('霜法师');
          expect(await screen.findByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
        } finally {
          Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousActEnvironment);
        }
      });

      it('ignores a submit made while the next entry is still pending, so the previous card is not published (CH-259 10-2)', async () => {
        prefillHarness.setOutcome('missing-card', notFound);
        const router = createMemoryRouter([{ path: '/trade/new', element: <TradePublishPage /> }], {
          initialEntries: ['/trade/new?cardSlug=aurora-knight'],
        });
        render(<RouterProvider router={router} />);
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        fireEvent.change(screen.getByRole('textbox', { name: /联系方式/ }), {
          target: { value: '微信 abc123' },
        });
        const form = screen.getByRole('button', { name: '发布意向' }).closest('form');
        expect(form).not.toBeNull();

        const previousActEnvironment: unknown = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
        Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
        try {
          const before = router.state.location.key;
          void router.navigate('/trade/new?cardSlug=missing-card');
          for (let i = 0; i < 50 && router.state.location.key === before; i += 1) {
            await Promise.resolve();
          }
          for (let i = 0; i < 10; i += 1) await Promise.resolve();
          expect(router.state.location.search).toBe('?cardSlug=missing-card');
          expect(document.body.textContent ?? '').not.toContain('极光骑士');
          if (form) fireEvent.submit(form);
          expect(publishHarness.mutate).not.toHaveBeenCalled();
          expect(screen.queryByText('请选择一张卡牌')).not.toBeInTheDocument();
        } finally {
          Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousActEnvironment);
        }

        expect(await screen.findByText(NOT_FOUND_TEXT)).toBeInTheDocument();
        if (form) fireEvent.submit(form);
        expect(publishHarness.mutate).not.toHaveBeenCalled();
        expect(await screen.findByText('请选择一张卡牌')).toBeInTheDocument();
      });

      it('shows the empty search box, not a skeleton or the old card, while a navigation to an entry without cardSlug is pending (CH-259 10-2)', async () => {
        const router = createMemoryRouter([{ path: '/trade/new', element: <TradePublishPage /> }], {
          initialEntries: ['/trade/new?cardSlug=aurora-knight'],
        });
        render(<RouterProvider router={router} />);
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );

        const previousActEnvironment: unknown = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
        Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
        try {
          const before = router.state.location.key;
          void router.navigate('/trade/new');
          for (let i = 0; i < 50 && router.state.location.key === before; i += 1) {
            await Promise.resolve();
          }
          for (let i = 0; i < 10; i += 1) await Promise.resolve();
          expect(router.state.location.search).toBe('');
          expect(document.body.textContent ?? '').not.toContain('极光骑士');
          expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
          expect(document.querySelector('[aria-busy="true"]')).toBeNull();
          expect(screen.getByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
        } finally {
          Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousActEnvironment);
        }
        expect(await screen.findByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
      });

      it('leaves the search box empty while going back from a prefilled entry to an entry without cardSlug is pending (CH-259 10-2)', async () => {
        const router = createMemoryRouter([{ path: '/trade/new', element: <TradePublishPage /> }], {
          initialEntries: ['/trade/new'],
        });
        render(<RouterProvider router={router} />);
        expect(await screen.findByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
        await act(async () => {
          await router.navigate('/trade/new?cardSlug=aurora-knight');
        });
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );

        const previousActEnvironment: unknown = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
        Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
        try {
          const before = router.state.location.key;
          void router.navigate(-1);
          for (let i = 0; i < 50 && router.state.location.key === before; i += 1) {
            await Promise.resolve();
          }
          for (let i = 0; i < 10; i += 1) await Promise.resolve();
          expect(router.state.location.search).toBe('');
          expect(screen.getByRole('combobox', { name: '卡牌' })).toHaveValue('');
        } finally {
          Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousActEnvironment);
        }
        expect(await screen.findByRole('combobox', { name: '卡牌' })).toHaveValue('');
      });

      it('ignores a submit made while a navigation to an entry with a hand-picked card is pending and the previous entry has a selected card (CH-259 10-14)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [frost];
        const router = createMemoryRouter([{ path: '/trade/new', element: <TradePublishPage /> }], {
          initialEntries: ['/trade/new'],
        });
        render(<RouterProvider router={router} />);
        await pickFrost(user);
        fireEvent.change(screen.getByRole('textbox', { name: /联系方式/ }), {
          target: { value: '微信 abc123' },
        });
        // The previous entry is a prefilled one, so it has a selected card that a submit
        // without the guard would publish.
        await act(async () => {
          await router.navigate('/trade/new?cardSlug=aurora-knight');
        });
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        const form = screen.getByRole('button', { name: '发布意向' }).closest('form');
        expect(form).not.toBeNull();

        const previousActEnvironment: unknown = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
        Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
        try {
          const before = router.state.location.key;
          void router.navigate(-1);
          for (let i = 0; i < 50 && router.state.location.key === before; i += 1) {
            await Promise.resolve();
          }
          for (let i = 0; i < 10; i += 1) await Promise.resolve();
          expect(router.state.location.search).toBe('');
          expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription(
            '霜法师',
          );
          if (form) fireEvent.submit(form);
          expect(publishHarness.mutate).not.toHaveBeenCalled();
        } finally {
          Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousActEnvironment);
        }

        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '霜法师',
        );
        if (form) fireEvent.submit(form);
        expect(publishHarness.mutate).toHaveBeenCalledTimes(1);
      });

      it('ignores Change while a navigation to an entry with a hand-picked card is pending, so the previous entry keeps its own hand-picked card (CH-259 10-2)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [aurora, frost];
        const router = createMemoryRouter([{ path: '/trade/new', element: <TradePublishPage /> }], {
          initialEntries: ['/trade/new'],
        });
        render(<RouterProvider router={router} />);
        await pickFrost(user);
        // Leave the first entry, then hand-pick another card on a second entry without cardSlug.
        await act(async () => {
          await router.navigate('/trade/new');
        });
        await user.type(await screen.findByRole('combobox', { name: '卡牌' }), '极光');
        await user.click(await screen.findByRole('option', { name: /极光骑士/ }));
        expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );

        const previousActEnvironment: unknown = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
        Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
        try {
          const before = router.state.location.key;
          void router.navigate(-1);
          for (let i = 0; i < 50 && router.state.location.key === before; i += 1) {
            await Promise.resolve();
          }
          for (let i = 0; i < 10; i += 1) await Promise.resolve();
          // The window draws the target entry's stored card, but the committed entry is still
          // the previous one, so an unguarded Change would delete the previous entry's card.
          expect(screen.getByRole('button', { name: '更换' })).toHaveAccessibleDescription(
            '霜法师',
          );
          fireEvent.click(screen.getByRole('button', { name: '更换' }));
        } finally {
          Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousActEnvironment);
        }

        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '霜法师',
        );
        await act(async () => {
          await router.navigate(1);
        });
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
      });

      // The prefill skeleton has its own status ("加载中…"), so the pick status is told apart by text.
      function pickStatusTexts() {
        return screen
          .getAllByRole('status')
          .map((node) => node.textContent ?? '')
          .filter((text) => text !== '加载中…' && text !== 'Loading…');
      }

      it('announces a hand pick in a visually hidden status and clears it on Change (CH-259 3-9, 259-34)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [aurora, frost];
        renderHistory('/trade/new');
        expect(pickStatusTexts()).toEqual(['']);
        const status = screen.getAllByRole('status').find((node) => node.textContent === '');
        expect(status).toHaveClass('sr-only');

        const picker = screen.getByRole('combobox', { name: '卡牌' });
        await user.click(picker);
        await user.keyboard('极光');
        await screen.findByRole('option', { name: /极光骑士/ });
        await user.keyboard('{ArrowDown}{Enter}');
        expect(pickStatusTexts()).toEqual(['已选择 极光骑士']);
        expect(screen.getByRole('button', { name: '更换' })).toHaveFocus();

        await user.click(screen.getByRole('button', { name: '更换' }));
        expect(pickStatusTexts()).toEqual(['']);

        await pickFrost(user);
        expect(pickStatusTexts()).toEqual(['已选择 霜法师']);
        await user.click(screen.getByRole('button', { name: '更换' }));
        expect(pickStatusTexts()).toEqual(['']);
        await pickFrost(user);
        expect(pickStatusTexts()).toEqual(['已选择 霜法师']);
      });

      it('announces the pick in English (259-34)', async () => {
        const user = userEvent.setup();
        rootStore.locale.setLocale('en-US');
        searchHarness.results = [frost];
        renderHistory('/trade/new');
        await user.type(screen.getByRole('combobox', { name: 'Card' }), '霜');
        await user.click(await screen.findByRole('option', { name: /霜法师/ }));
        expect(pickStatusTexts()).toEqual(['Selected 霜法师']);
        expect(screen.getByRole('button', { name: 'Change' })).toHaveFocus();
      });

      it('empties the pick status on a language switch and announces the next pick in the new language (CH-259 3-9)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [aurora];
        renderHistory('/trade/new');
        const picker = screen.getByRole('combobox', { name: '卡牌' });
        await user.click(picker);
        await user.keyboard('极光');
        await screen.findByRole('option', { name: /极光骑士/ });
        await user.keyboard('{ArrowDown}{Enter}');
        expect(pickStatusTexts()).toEqual(['已选择 极光骑士']);

        act(() => rootStore.locale.setLocale('en-US'));
        expect(pickStatusTexts()).toEqual(['']);
        expect(screen.getByRole('button', { name: 'Change' })).toHaveAccessibleDescription(
          '极光骑士',
        );

        await user.click(screen.getByRole('button', { name: 'Change' }));
        await user.type(screen.getByRole('combobox', { name: 'Card' }), '极光');
        await user.click(await screen.findByRole('option', { name: /极光骑士/ }));
        expect(pickStatusTexts()).toEqual(['Selected 极光骑士']);
      });

      it('says nothing for a prefill, a successful Retry or a hand-picked card restored by history (259-34)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [frost];
        prefillHarness.setOutcome('broken-card', serverError);
        renderHistory('/trade/new?cardSlug=aurora-knight');
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '极光骑士',
        );
        expect(pickStatusTexts()).toEqual(['']);

        await user.click(screen.getByRole('button', { name: 'go-broken' }));
        await user.click(await screen.findByRole('button', { name: '重试' }));
        prefillHarness.setOutcome('broken-card', { kind: 'ok' });
        act(() => prefillHarness.settle('broken-card'));
        expect(screen.getByRole('button', { name: '更换' })).toHaveFocus();
        expect(pickStatusTexts()).toEqual(['']);

        await user.click(screen.getByRole('button', { name: '更换' }));
        await pickFrost(user);
        expect(pickStatusTexts()).toEqual(['已选择 霜法师']);
        await user.click(screen.getByRole('button', { name: 'go-none' }));
        expect(await screen.findByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
        expect(pickStatusTexts()).toEqual(['']);
        await user.click(screen.getByRole('button', { name: 'history-back' }));
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '霜法师',
        );
        expect(pickStatusTexts()).toEqual(['']);
      });

      it('clears the card-required error when an entry gets its hand-picked card back and keeps the other field errors (CH-259 10-16, 259-35)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [frost];
        renderHistory('/trade/new');
        await pickFrost(user);
        await user.click(screen.getByRole('button', { name: 'go-none' }));
        await user.type(await screen.findByRole('textbox', { name: /价格/ }), 'abc');
        await user.click(screen.getByRole('button', { name: '发布意向' }));
        expect(await screen.findByText('请选择一张卡牌')).toHaveAttribute('id', 'trade-card-error');
        const priceError = document.getElementById('trade-price-error')?.textContent;
        expect(priceError).toBeTruthy();
        expect(screen.getByText('联系方式需要 2–200 个字')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'history-back' }));
        expect(await screen.findByRole('button', { name: '更换' })).toHaveAccessibleDescription(
          '霜法师',
        );
        expect(document.querySelector('#trade-card-error')).toBeNull();
        expect(document.getElementById('trade-price-error')?.textContent).toBe(priceError);
        expect(screen.getByText('联系方式需要 2–200 个字')).toBeInTheDocument();
      });

      it('forgets the stored hand-picked card when the picker sends null (CH-259 10-17, 259-35)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [frost];
        renderHistory('/trade/new');
        await pickFrost(user);
        const sendNull = pickerHarness.lastOnValueChange;
        expect(sendNull).not.toBeNull();
        // The Combobox clear button and Escape send null; the selected group has neither, so the
        // callback is called directly (spec 10-17 allows this).
        act(() => sendNull?.(null));
        expect(await screen.findByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
        expect(pickStatusTexts()).toEqual(['']);

        await user.click(screen.getByRole('button', { name: 'go-none' }));
        await user.click(screen.getByRole('button', { name: 'history-back' }));
        expect(await screen.findByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '更换' })).not.toBeInTheDocument();
        expect(screen.queryByText('霜法师')).not.toBeInTheDocument();
      });

      it('stops announcing the previous pick while the next entry is still pending (CH-259 3-9, 259-34)', async () => {
        const user = userEvent.setup();
        searchHarness.results = [frost];
        const router = createMemoryRouter([{ path: '/trade/new', element: <TradePublishPage /> }], {
          initialEntries: ['/trade/new'],
        });
        render(<RouterProvider router={router} />);
        await pickFrost(user);
        expect(pickStatusTexts()).toEqual(['已选择 霜法师']);

        const previousActEnvironment: unknown = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
        Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
        try {
          const before = router.state.location.key;
          void router.navigate('/trade/new');
          for (let i = 0; i < 50 && router.state.location.key === before; i += 1) {
            await Promise.resolve();
          }
          for (let i = 0; i < 10; i += 1) await Promise.resolve();
          expect(screen.getByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
          expect(pickStatusTexts()).toEqual(['']);
        } finally {
          Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousActEnvironment);
        }
        expect(await screen.findByRole('combobox', { name: '卡牌' })).toBeInTheDocument();
        expect(pickStatusTexts()).toEqual(['']);
      });

      it('uses the English copy for not found, load failed and retrying', async () => {
        const user = userEvent.setup();
        rootStore.locale.setLocale('en-US');
        prefillHarness.setOutcome('missing-card', notFound);
        prefillHarness.setOutcome('broken-card', serverError);
        renderHistory('/trade/new?cardSlug=missing-card');
        expect(screen.getByText("Couldn't find that card. Pick another one.")).toHaveAttribute(
          'role',
          'alert',
        );
        expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'go-broken' }));
        expect(
          screen.getByText("Couldn't load this card. The service isn't responding."),
        ).toHaveAttribute('role', 'alert');
        await user.click(screen.getByRole('button', { name: 'Retry' }));
        expect(screen.getByRole('button', { name: 'Retrying…' })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
      });
    });
  });

  it('focuses the contact field when the card is already selected', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/trade/new?cardSlug=aurora-knight']}>
        <TradePublishPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('极光骑士')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '发布意向' }));
    expect(await screen.findByText('联系方式需要 2–200 个字')).toBeInTheDocument();
    expect(screen.queryByText('请选择一张卡牌')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /联系方式/ })).toHaveFocus();
  });

  it('shows the shared rate-limit copy instead of the raw error', async () => {
    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );

    act(() => {
      publishHarness.onError?.({
        message: 'Too many requests',
        data: { code: 'TOO_MANY_REQUESTS', appCode: APP_ERROR_CODES.TOO_MANY_REQUESTS },
      });
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('发布太频繁，请稍后再试');
    expect(screen.getByRole('alert')).not.toHaveTextContent('Too many requests');
  });

  it('clears the session and returns to login when publishing is rejected', () => {
    function Where() {
      const location = useLocation();
      return (
        <p data-testid="where">
          {location.pathname}|{JSON.stringify(location.state)}
        </p>
      );
    }

    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
        <Where />
      </MemoryRouter>,
    );

    act(() => {
      publishHarness.onError?.({
        message: 'UNAUTHORIZED',
        data: { code: 'UNAUTHORIZED', appCode: APP_ERROR_CODES.UNAUTHORIZED },
      });
    });

    expect(rootStore.session.token).toBeNull();
    expect(screen.getByTestId('where')).toHaveTextContent(
      '/login|{"from":"/trade/new","notice":"sessionExpired"}',
    );
    expect(screen.queryByText('UNAUTHORIZED')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the mapped validation copy instead of the raw server text', async () => {
    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );

    act(() => {
      publishHarness.onError?.({
        message: 'Must be a kebab-case slug',
        data: { code: 'BAD_REQUEST', appCode: 'VALIDATION' },
      });
    });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('填写的内容不符合要求，请修改后再试');
    expect(alert).not.toHaveTextContent('kebab-case');
    expect(alert).not.toHaveTextContent('VALIDATION');
    expect(alert).not.toHaveTextContent('BAD_REQUEST');
  });

  it('falls back to a text link when a preview image fails to load', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );

    await user.type(
      screen.getByRole('textbox', { name: /实物图链接/ }),
      'https://example.com/broken.png',
    );

    const img = document.querySelector('img[src="https://example.com/broken.png"]');
    if (!(img instanceof HTMLImageElement)) throw new Error('preview img is missing');
    fireEvent.error(img);

    const fallback = await screen.findByRole('link', { name: '图片 1' });
    expect(fallback).toHaveAttribute('href', 'https://example.com/broken.png');
    expect(document.querySelector('img[src="https://example.com/broken.png"]')).toBeNull();
  });

  it('falls back when a cached preview already has no natural width', async () => {
    const user = userEvent.setup();
    const imageProto = HTMLImageElement.prototype;
    const complete = Object.getOwnPropertyDescriptor(imageProto, 'complete');
    const naturalWidth = Object.getOwnPropertyDescriptor(imageProto, 'naturalWidth');
    Object.defineProperty(imageProto, 'complete', { configurable: true, get: () => true });
    Object.defineProperty(imageProto, 'naturalWidth', { configurable: true, get: () => 0 });
    try {
      render(
        <MemoryRouter initialEntries={['/trade/new']}>
          <TradePublishPage />
        </MemoryRouter>,
      );
      await user.type(
        screen.getByRole('textbox', { name: /实物图链接/ }),
        'https://example.com/cached.png',
      );
      const fallback = await screen.findByRole('link', { name: '图片 1' });
      expect(fallback).toHaveAttribute('href', 'https://example.com/cached.png');
      expect(document.querySelector('img[src="https://example.com/cached.png"]')).toBeNull();
    } finally {
      if (complete) Object.defineProperty(imageProto, 'complete', complete);
      if (naturalWidth) Object.defineProperty(imageProto, 'naturalWidth', naturalWidth);
    }
  });

  it('rejects an image link longer than 2048 characters in shared copy', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/trade/new?cardSlug=aurora-knight']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('极光骑士')).toBeInTheDocument();
    const images = screen.getByRole('textbox', { name: /实物图链接/ });
    fireEvent.change(images, {
      target: { value: `https://example.com/${'a'.repeat(2048)}` },
    });
    await user.type(screen.getByRole('textbox', { name: /联系方式/ }), 'wechat');
    await user.click(screen.getByRole('button', { name: '发布意向' }));

    expect(screen.getByText('图片链接最长 2048 个字符')).toBeInTheDocument();
    expect(screen.queryByText(/Too big/)).not.toBeInTheDocument();
    expect(images).toHaveFocus();
  });

  it('rejects a price string longer than 64 characters in shared copy', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/trade/new?cardSlug=aurora-knight']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('极光骑士')).toBeInTheDocument();
    const price = screen.getByRole('textbox', { name: '价格（可空）' });
    fireEvent.change(price, { target: { value: '0'.repeat(65) } });
    await user.type(screen.getByRole('textbox', { name: /联系方式/ }), 'wechat');
    await user.click(screen.getByRole('button', { name: '发布意向' }));

    expect(screen.getByText('价格最长 64 个字符')).toBeInTheDocument();
    expect(screen.queryByText(/Too big/)).not.toBeInTheDocument();
    expect(price).toHaveFocus();
  });

  it.each([
    ['condition', '品相', 'trade-condition-error'],
    ['language', '语言', 'trade-language-error'],
    ['currency', '货币', 'trade-currency-error'],
  ] as const)(
    'puts a %s schema failure on that dropdown and focuses its trigger',
    async (field, label, errorId) => {
      const user = userEvent.setup();
      render(
        <MemoryRouter initialEntries={['/trade/new?cardSlug=aurora-knight']}>
          <TradePublishPage />
        </MemoryRouter>,
      );
      expect(await screen.findByText('极光骑士')).toBeInTheDocument();
      await user.type(screen.getByRole('textbox', { name: /联系方式/ }), 'wechat');
      schemaHarness.failOn = field;
      await user.click(screen.getByRole('button', { name: '发布意向' }));

      const trigger = screen.getByRole('combobox', { name: label });
      expect(trigger).toHaveAttribute('aria-invalid', 'true');
      expect(trigger).toHaveAttribute('aria-describedby', errorId);
      expect(document.getElementById(errorId)).toHaveClass('text-xs', 'text-danger');
      expect(trigger).toHaveAccessibleDescription(document.getElementById(errorId)!.textContent!);
      expect(document.activeElement).toBe(trigger);
      expect(screen.queryByText('请选择一张卡牌')).not.toBeInTheDocument();
    },
  );

  it('leaves the dropdown triggers without aria-invalid while valid', () => {
    render(
      <MemoryRouter initialEntries={['/trade/new']}>
        <TradePublishPage />
      </MemoryRouter>,
    );
    for (const name of ['品相', '语言', '货币']) {
      const trigger = screen.getByRole('combobox', { name });
      expect(trigger).not.toHaveAttribute('aria-invalid');
      expect(trigger).not.toHaveAttribute('aria-describedby');
    }
  });
});

describe('SelectField', () => {
  const options = [{ value: 'CNY', label: 'CNY' }];

  it.each([undefined, false])('has no aria-invalid or error text when invalid is %s', (invalid) => {
    render(
      <SelectField
        label="货币"
        value="CNY"
        onValueChange={() => {}}
        options={options}
        invalid={invalid}
        errorId="x-error"
      />,
    );
    const trigger = screen.getByRole('combobox', { name: '货币' });
    expect(trigger).not.toHaveAttribute('aria-invalid');
    expect(trigger).not.toHaveAttribute('aria-describedby');
    expect(document.getElementById('x-error')).toBeNull();
  });

  it('marks the trigger invalid and describes it with the error', () => {
    render(
      <SelectField
        label="货币"
        value="CNY"
        onValueChange={() => {}}
        options={options}
        invalid
        error="请选择货币"
        errorId="x-error"
      />,
    );
    const trigger = screen.getByRole('combobox', { name: '货币' });
    expect(trigger).toHaveAttribute('aria-invalid', 'true');
    expect(trigger).toHaveAccessibleDescription('请选择货币');
  });
});
