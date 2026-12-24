import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as shared from '@repo/shared';
import type { LocaleStore } from '@repo/stores';
import { captureSentryException } from './sentry';
import { switchLocale } from './switch-locale';

// Backlog item 27 (1), batch G: when the en-US copy chunk cannot load, the page
// stays in the current language and the failure is reported; when it loads,
// the language changes only after the copy is registered.

vi.mock('./sentry', () => ({
  captureSentryException: vi.fn(),
}));

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Lets every pending microtask and timer callback run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.spyOn(shared, 'loadLocale');
});

describe('switchLocale when the en-US copy fails to load', () => {
  const setLocale = vi.fn();
  const store: LocaleStore = { locale: 'zh-CN', setLocale };

  beforeEach(() => {
    vi.mocked(shared.loadLocale).mockReset();
    vi.mocked(captureSentryException).mockReset();
    setLocale.mockReset();
  });

  it('keeps the current language and reports the failure once', async () => {
    const failure = new TypeError('Failed to fetch dynamically imported module');
    vi.mocked(shared.loadLocale).mockRejectedValue(failure);

    await switchLocale({ store, locale: 'en-US' });
    await settle();

    expect(shared.loadLocale).toHaveBeenCalledWith('en-US');
    expect(setLocale).not.toHaveBeenCalled();
    expect(captureSentryException).toHaveBeenCalledTimes(1);
    expect(captureSentryException).toHaveBeenCalledWith(
      failure,
      expect.objectContaining({ stage: 'switchLocale', locale: 'en-US' }),
    );
  });

  it('switches to en-US once, only after the copy has loaded', async () => {
    const load = deferred();
    vi.mocked(shared.loadLocale).mockReturnValue(load.promise);

    const switching = switchLocale({ store, locale: 'en-US' });
    await settle();
    expect(setLocale).not.toHaveBeenCalled();

    load.resolve();
    await switching;

    expect(setLocale).toHaveBeenCalledTimes(1);
    expect(setLocale).toHaveBeenCalledWith('en-US');
    expect(captureSentryException).not.toHaveBeenCalled();
  });
});
