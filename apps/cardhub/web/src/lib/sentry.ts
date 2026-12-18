import type * as SentryClientModule from './sentry-client';

/**
 * CH-255 B: @sentry/react (about 27 KB gzip with the exports the app uses) is
 * no longer in the entry chunk. `startSentry` loads it in its own chunk
 * SENTRY_LOAD_DELAY_MS after the window load event, when the page is idle, or
 * at the first error, whichever comes first. Errors before that are kept in a
 * short queue, including uncaught errors and rejections, and sent right after
 * `init`, so AC7-18/AC8-6 still see an envelope within a second.
 */
type SentryClient = Pick<typeof SentryClientModule, 'init' | 'captureException'> & {
  redactBreadcrumb?: typeof SentryClientModule.redactBreadcrumb;
  redactEvent?: typeof SentryClientModule.redactEvent;
};
export type SentryLoader = () => Promise<SentryClient>;

type PendingCapture = {
  error: unknown;
  extra?: Record<string, unknown>;
  tags?: Record<string, string>;
};

/** Enough for a burst of boot errors; later ones are dropped, not kept forever. */
export const SENTRY_PENDING_MAX = 20;
/**
 * Wait this long after the window load event before fetching Sentry. The route
 * chunk and the first data request are still in flight at load on a phone; a
 * 27 KB chunk fetched then competes with them for bandwidth and pushes LCP out
 * (measured in CH-255 B). An error skips the wait.
 */
export const SENTRY_LOAD_DELAY_MS = 3_000;
/** requestIdleCallback timeout: after the delay, load within this even on a busy page. */
export const SENTRY_IDLE_TIMEOUT_MS = 2_000;

type SentryState =
  | { kind: 'idle' }
  | { kind: 'loading'; promise: Promise<void> }
  | { kind: 'ready'; sentry: SentryClient }
  | { kind: 'failed' };

let state: SentryState = { kind: 'idle' };
let pending: PendingCapture[] = [];
let loader: SentryLoader = () => import('./sentry-client');
let removeGlobalListeners: (() => void) | null = null;

function nonEmpty(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

/** Read at call time so a runtime `/config.js` DSN is visible after boot. */
export function readSentryDsn(): string | undefined {
  const runtimeConfig = typeof window !== 'undefined' ? window.__CARDHUB_CONFIG__ : undefined;
  return (
    nonEmpty(runtimeConfig?.SENTRY_DSN) ??
    nonEmpty(import.meta.env.VITE_SENTRY_DSN as string | undefined)
  );
}

export function readSentryEnvironment(): string {
  const runtimeConfig = typeof window !== 'undefined' ? window.__CARDHUB_CONFIG__ : undefined;
  return (
    nonEmpty(runtimeConfig?.SENTRY_ENVIRONMENT) ?? (import.meta.env.MODE as string) ?? 'development'
  );
}

export function readSentryRelease(): string | undefined {
  const runtimeConfig = typeof window !== 'undefined' ? window.__CARDHUB_CONFIG__ : undefined;
  return nonEmpty(runtimeConfig?.GIT_SHA);
}

function send(sentry: SentryClient, capture: PendingCapture): void {
  const { error, extra, tags } = capture;
  if (extra || tags) {
    sentry.captureException(error, {
      ...(extra ? { extra } : {}),
      ...(tags ? { tags } : {}),
    });
    return;
  }
  sentry.captureException(error);
}

function ensureSentryLoaded(): Promise<void> {
  if (state.kind === 'loading') return state.promise;
  if (state.kind !== 'idle') return Promise.resolve();
  const dsn = readSentryDsn();
  if (!dsn) return Promise.resolve();
  const promise = loader().then(
    (sentry) => {
      sentry.init({
        dsn,
        environment: readSentryEnvironment(),
        release: readSentryRelease(),
        tracesSampleRate: Number(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
        // CH-208: presigned upload URLs (XHR breadcrumbs, error text) lose their query.
        beforeBreadcrumb: sentry.redactBreadcrumb,
        beforeSend: sentry.redactEvent,
      });
      // Sentry's own global handlers take over from here.
      removeGlobalListeners?.();
      removeGlobalListeners = null;
      state = { kind: 'ready', sentry };
      const queued = pending;
      pending = [];
      queued.forEach((capture) => send(sentry, capture));
    },
    () => {
      // The chunk failed (offline, blocked): drop the queue, keep the page.
      removeGlobalListeners?.();
      removeGlobalListeners = null;
      state = { kind: 'failed' };
      pending = [];
    },
  );
  state = { kind: 'loading', promise };
  return promise;
}

function enqueue(capture: PendingCapture): void {
  if (pending.length < SENTRY_PENDING_MAX) pending.push(capture);
  void ensureSentryLoaded();
}

/**
 * Called once from main.tsx. With no DSN it does nothing. Otherwise it records
 * uncaught errors until Sentry is in, and loads Sentry when the page is idle.
 */
export function startSentry({ win = window }: { win?: Window } = {}): Promise<void> {
  if (!readSentryDsn() || state.kind !== 'idle') return Promise.resolve();
  const onError = (event: ErrorEvent) => {
    enqueue({ error: event.error ?? new Error(event.message) });
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    enqueue({ error: event.reason });
  };
  win.addEventListener('error', onError);
  win.addEventListener('unhandledrejection', onRejection);
  removeGlobalListeners = () => {
    win.removeEventListener('error', onError);
    win.removeEventListener('unhandledrejection', onRejection);
  };
  return new Promise((resolve) => {
    const run = () => {
      void ensureSentryLoaded().then(resolve);
    };
    const whenIdle = () => {
      if (typeof win.requestIdleCallback === 'function') {
        win.requestIdleCallback(run, { timeout: SENTRY_IDLE_TIMEOUT_MS });
      } else {
        run();
      }
    };
    const afterDelay = () => {
      win.setTimeout(whenIdle, SENTRY_LOAD_DELAY_MS);
    };
    if (win.document.readyState === 'complete') afterDelay();
    else win.addEventListener('load', afterDelay, { once: true });
  });
}

export function captureSentryException(
  error: unknown,
  extra?: Record<string, unknown>,
  tags?: Record<string, string>,
): void {
  if (!readSentryDsn()) return;
  const capture: PendingCapture = {
    error,
    ...(extra ? { extra } : {}),
    ...(tags ? { tags } : {}),
  };
  if (state.kind === 'ready') {
    send(state.sentry, capture);
    return;
  }
  if (state.kind === 'failed') return;
  enqueue(capture);
}

/** Resolves once a load that is under way has finished (tests, flush on demand). */
export function sentryReady(): Promise<void> {
  return state.kind === 'loading' ? state.promise : Promise.resolve();
}

/** Test seam: fresh state and an injectable loader. */
export function resetSentryForTests({ load }: { load?: SentryLoader } = {}): void {
  removeGlobalListeners?.();
  removeGlobalListeners = null;
  state = { kind: 'idle' };
  pending = [];
  loader = load ?? (() => import('./sentry-client'));
}
