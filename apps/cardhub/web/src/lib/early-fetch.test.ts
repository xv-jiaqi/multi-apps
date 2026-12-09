import { createTRPCClient, httpBatchLink, TRPCClientError } from '@trpc/client';
import type { AppRouter } from '@repo/trpc-contract';
import type { EarlyStore } from '../early/early-start';
import { earlySeriesBatchUrl } from '../early/early-start';
import { seriesCardListInput, seriesDetailInput } from './series-detail-queries';
import { parseSeriesListParams } from './series-list-params';
import { createEarlyAwareFetch, EARLY_RESPONSE_MAX_AGE_MS } from './early-fetch';

const TRPC_URL = 'https://api.example.test/trpc';
const SLUG = 'celestial-dawn';
const URL_EARLY = earlySeriesBatchUrl(TRPC_URL, SLUG);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const okBatch = (title: string) => [
  { result: { data: { slug: SLUG, title } } },
  { result: { data: { items: [], total: 0 } } },
];

const serverError = [
  {
    error: {
      message: 'Internal Server Error',
      code: -32603,
      data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500, path: 'series.bySlug' },
    },
  },
  {
    error: {
      message: 'Internal Server Error',
      code: -32603,
      data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500, path: 'cards.listBySeries' },
    },
  },
];

function setup({ store, now = 1_000, token }: { store: EarlyStore; now?: number; token?: string }) {
  const network = vi.fn(async () => json(okBatch('from network')));
  const client = createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url: TRPC_URL,
        headers: () => (token ? { authorization: `Bearer ${token}` } : {}),
        fetch: createEarlyAwareFetch({ store: () => store, fetch: network, now: () => now }),
      }),
    ],
  });
  const load = async () => {
    const { state } = parseSeriesListParams(new URLSearchParams(''), null);
    const [series] = await Promise.all([
      client.series.bySlug.query(seriesDetailInput(SLUG)),
      client.cards.listBySeries.query(seriesCardListInput(SLUG, state)),
    ]);
    return series;
  };
  return { network, load };
}

describe('createEarlyAwareFetch with a real tRPC client', () => {
  it('answers the first matching batch from the early request, then uses the network', async () => {
    const store: EarlyStore = {
      [URL_EARLY]: { promise: Promise.resolve(json(okBatch('from early'))), startedAt: 900 },
    };
    const { network, load } = setup({ store });
    expect(await load()).toMatchObject({ title: 'from early' });
    expect(network).not.toHaveBeenCalled();
    expect(store).toEqual({});
    expect(await load()).toMatchObject({ title: 'from network' });
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('surfaces an early 500 as the same tRPC error, and the retry goes to the network', async () => {
    const store: EarlyStore = {
      [URL_EARLY]: { promise: Promise.resolve(json(serverError, 500)), startedAt: 900 },
    };
    const { network, load } = setup({ store });
    const error = await load().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TRPCClientError);
    expect(error).toMatchObject({ data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } });
    expect(network).not.toHaveBeenCalled();
    expect(await load()).toMatchObject({ title: 'from network' });
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('falls back to the network when the early request failed to connect', async () => {
    const failed = Promise.reject(new TypeError('Failed to fetch'));
    // early-start marks its promise handled the same way.
    failed.catch(() => undefined);
    const store: EarlyStore = { [URL_EARLY]: { promise: failed, startedAt: 900 } };
    const { network, load } = setup({ store });
    expect(await load()).toMatchObject({ title: 'from network' });
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('drops a stale early response', async () => {
    const store: EarlyStore = {
      [URL_EARLY]: { promise: Promise.resolve(json(okBatch('stale'))), startedAt: 0 },
    };
    const { network, load } = setup({ store, now: EARLY_RESPONSE_MAX_AGE_MS + 1 });
    expect(await load()).toMatchObject({ title: 'from network' });
    expect(network).toHaveBeenCalledTimes(1);
    expect(store).toEqual({});
  });

  it('never answers a signed-in request from the anonymous early request', async () => {
    const store: EarlyStore = {
      [URL_EARLY]: { promise: Promise.resolve(json(okBatch('anonymous'))), startedAt: 900 },
    };
    const { network, load } = setup({ store, token: 'jwt' });
    expect(await load()).toMatchObject({ title: 'from network' });
    expect(network).toHaveBeenCalledTimes(1);
    expect(Object.keys(store)).toEqual([URL_EARLY]);
  });
});
