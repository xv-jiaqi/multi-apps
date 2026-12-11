import { APP_ERROR_CODES } from '@repo/shared';
import type * as Shared from '@repo/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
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
        useQuery: (input: { slug: string }, options?: { enabled?: boolean }) =>
          options?.enabled && input.slug
            ? {
                data: {
                  slug: input.slug,
                  name: cardNames[input.slug] ?? '极光骑士',
                  rarity: 'rare',
                  imageUrl: null,
                  seriesSlug: 'starter',
                  seriesTitle: '启程',
                },
                isLoading: false,
                isError: false,
              }
            : { data: undefined, isLoading: false, isError: false },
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
          return { mutate: vi.fn(), isPending: false };
        },
      },
    },
  },
}));

describe('TradePublishPage', () => {
  beforeEach(() => {
    schemaHarness.failOn = null;
    searchHarness.results = [];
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

    it('adds a visually hidden h1 between the breadcrumb and the login box when signed out', () => {
      rootStore.session.signOut();
      renderPage();
      const heading = screen.getByRole('heading', { level: 1, name: '发布交易意向' });
      expect(heading).toHaveClass('sr-only');
      expect(document.querySelectorAll('h1')).toHaveLength(1);
      const login = screen.getByRole('link', { name: '登录后即可发布意向' });
      const breadcrumb = screen.getByRole('navigation', { name: '面包屑导航' });
      expect(
        breadcrumb.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        heading.compareDocumentPosition(login) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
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
          <button type="button" onClick={() => navigate('/trade/new?cardSlug=frost-mage')}>
            go-frost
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
