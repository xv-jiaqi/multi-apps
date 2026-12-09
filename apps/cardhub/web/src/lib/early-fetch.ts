import type { EarlyStore } from '../early/early-start';

/** An early response older than this is dropped; the page fetches again. */
export const EARLY_RESPONSE_MAX_AGE_MS = 10_000;

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function hasAuthorization(init: RequestInit | undefined): boolean {
  const headers = init?.headers;
  if (!headers) return false;
  return new Headers(headers).has('authorization');
}

/** Removes and returns the early response for `url`, if it is still fresh. */
export function takeEarlyResponse({
  store,
  url,
  now,
}: {
  store: EarlyStore | undefined;
  url: string;
  now: number;
}): Promise<Response> | null {
  if (!store) return null;
  const entry = store[url];
  if (!entry) return null;
  delete store[url];
  if (now - entry.startedAt > EARLY_RESPONSE_MAX_AGE_MS) return null;
  return entry.promise;
}

/**
 * fetch for tRPC's httpBatchLink. The first GET whose URL equals a request
 * that early-start already sent gets that response instead of a second
 * request. A failed early request falls back to the network; an HTTP error
 * response is returned as is, so tRPC and React Query see the same error and
 * retry rules as before (cut-6 AC6-11).
 */
export function createEarlyAwareFetch({
  store,
  fetch,
  now,
}: {
  store: () => EarlyStore | undefined;
  fetch: FetchLike;
  now: () => number;
}): FetchLike {
  return (input, init) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET' || hasAuthorization(init)) return fetch(input, init);
    const early = takeEarlyResponse({ store: store(), url: requestUrl(input), now: now() });
    if (!early) return fetch(input, init);
    return early.catch(() => fetch(input, init));
  };
}
