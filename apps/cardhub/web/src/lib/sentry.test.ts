import {
  type SentryLoader,
  SENTRY_LOAD_DELAY_MS,
  SENTRY_PENDING_MAX,
  captureSentryException,
  resetSentryForTests,
  sentryReady,
  startSentry,
} from './sentry';

type SentryClient = Awaited<ReturnType<SentryLoader>>;

function fakeSentry() {
  const init = vi.fn();
  const captureException = vi.fn(() => 'event-id');
  const mod: SentryClient = { init, captureException };
  let resolve: (value: SentryClient) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const loaded = new Promise<SentryClient>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const load = vi.fn<SentryLoader>(() => loaded);
  return {
    init,
    captureException,
    load,
    finish: () => resolve(mod),
    fail: () => reject(new TypeError('Failed to fetch dynamically imported module')),
  };
}

beforeEach(() => {
  window.__CARDHUB_CONFIG__ = { SENTRY_DSN: 'https://public@example.invalid/1', GIT_SHA: 'abc123' };
});

afterEach(() => {
  vi.useRealTimers();
  resetSentryForTests();
  delete window.__CARDHUB_CONFIG__;
  vi.unstubAllGlobals();
});

describe('Sentry loaded off the entry chunk', () => {
  it('loads nothing and records nothing without a DSN', async () => {
    delete window.__CARDHUB_CONFIG__;
    const sentry = fakeSentry();
    resetSentryForTests({ load: sentry.load });
    await startSentry();
    captureSentryException(new Error('x'));
    expect(sentry.load).not.toHaveBeenCalled();
  });

  it('waits for the delay after load, then loads and inits with the runtime config', async () => {
    vi.useFakeTimers();
    const sentry = fakeSentry();
    resetSentryForTests({ load: sentry.load });
    const started = startSentry();
    expect(document.readyState).toBe('complete');
    await vi.advanceTimersByTimeAsync(SENTRY_LOAD_DELAY_MS - 1);
    expect(sentry.load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(sentry.load).toHaveBeenCalledTimes(1);
    sentry.finish();
    await started;
    vi.useRealTimers();
    expect(sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({ dsn: 'https://public@example.invalid/1', release: 'abc123' }),
    );
  });

  it('sends errors captured before Sentry loaded, with their extra and tags, after init', async () => {
    const sentry = fakeSentry();
    resetSentryForTests({ load: sentry.load });
    const early = new Error('before load');
    captureSentryException(early, { componentStack: 'at App' }, { route: '/series' });
    expect(sentry.load).toHaveBeenCalledTimes(1);
    expect(sentry.captureException).not.toHaveBeenCalled();
    sentry.finish();
    await sentryReady();
    expect(sentry.init.mock.invocationCallOrder[0]).toBeLessThan(
      sentry.captureException.mock.invocationCallOrder[0] ?? 0,
    );
    expect(sentry.captureException).toHaveBeenCalledWith(early, {
      extra: { componentStack: 'at App' },
      tags: { route: '/series' },
    });
    const later = new Error('after load');
    captureSentryException(later);
    expect(sentry.captureException).toHaveBeenLastCalledWith(later);
    expect(sentry.load).toHaveBeenCalledTimes(1);
  });

  it('keeps uncaught errors and rejections raised before Sentry loaded', async () => {
    const sentry = fakeSentry();
    resetSentryForTests({ load: sentry.load });
    void startSentry();
    expect(sentry.load).not.toHaveBeenCalled();
    const thrown = new Error('uncaught at boot');
    window.dispatchEvent(new ErrorEvent('error', { error: thrown, message: thrown.message }));
    const reason = new Error('rejected at boot');
    const rejection = new Event('unhandledrejection');
    Object.defineProperty(rejection, 'reason', { value: reason });
    window.dispatchEvent(rejection);
    sentry.finish();
    await sentryReady();
    expect(sentry.captureException.mock.calls).toEqual([[thrown], [reason]]);
  });

  it('keeps at most SENTRY_PENDING_MAX errors before load', async () => {
    const sentry = fakeSentry();
    resetSentryForTests({ load: sentry.load });
    for (let index = 0; index < SENTRY_PENDING_MAX + 5; index += 1) {
      captureSentryException(new Error(`boot ${index}`));
    }
    sentry.finish();
    await sentryReady();
    expect(sentry.captureException).toHaveBeenCalledTimes(SENTRY_PENDING_MAX);
  });

  it('drops the queue and stays quiet when the Sentry chunk fails to load', async () => {
    const sentry = fakeSentry();
    resetSentryForTests({ load: sentry.load });
    captureSentryException(new Error('before load'));
    sentry.fail();
    await sentryReady();
    expect(() => {
      captureSentryException(new Error('after failure'));
    }).not.toThrow();
    expect(sentry.load).toHaveBeenCalledTimes(1);
    expect(sentry.captureException).not.toHaveBeenCalled();
  });
});
