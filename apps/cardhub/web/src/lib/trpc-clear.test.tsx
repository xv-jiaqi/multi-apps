import { describe, expect, it } from 'vitest';
import { StrictMode } from 'react';
import { act, render } from '@testing-library/react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { clearNotificationCache } from './notification-cache';
import { clearActiveQueryClient, TrpcProvider } from './trpc';

// tRPC v11 react-query keys: [path segments, { input, type }].
const KEYS = {
  topic: [['forum', 'topics', 'bySlug'], { input: { slug: 't' }, type: 'query' }],
  list: [['forum', 'topics', 'list'], { input: { limit: 20 }, type: 'infinite' }],
  replies: [['forum', 'replies', 'list'], { input: { topicId: 'x', limit: 20 }, type: 'infinite' }],
  me: [['auth', 'me'], { type: 'query' }],
  unread: [['notifications', 'unreadCount'], { type: 'query' }],
  collection: [['collection', 'byCard'], { input: { cardId: 'c' }, type: 'query' }],
};

function mountClient({ strict = false }: { strict?: boolean } = {}): QueryClient {
  let client: QueryClient | null = null;
  function Grab() {
    client = useQueryClient();
    return null;
  }
  const tree = (
    <TrpcProvider>
      <Grab />
    </TrpcProvider>
  );
  render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  if (!client) throw new Error('QueryClient did not mount');
  const mounted: QueryClient = client;
  Object.values(KEYS).forEach((key) => mounted.setQueryData(key, { seeded: true }));
  return mounted;
}

function cachedKeys(client: QueryClient): string[] {
  return client
    .getQueryCache()
    .getAll()
    .map((query) => JSON.stringify(query.queryKey[0]))
    .sort();
}

describe('clearActiveQueryClient (CH-226 §5)', () => {
  it('keeps only the public forum reads on a silent forum sign-out', () => {
    const client = mountClient();
    act(() => clearActiveQueryClient({ scope: 'keepPublicForumReads' }));
    expect(cachedKeys(client)).toEqual(
      [
        JSON.stringify(['forum', 'replies', 'list']),
        JSON.stringify(['forum', 'topics', 'bySlug']),
        JSON.stringify(['forum', 'topics', 'list']),
      ].sort(),
    );
    expect(client.getQueryData(KEYS.topic)).toEqual({ seeded: true });
  });

  it('clears everything by default, as before', () => {
    const client = mountClient();
    act(() => clearActiveQueryClient());
    expect(cachedKeys(client)).toEqual([]);
  });

  // main.tsx renders under StrictMode. React runs a useState initializer twice
  // there and keeps one result, so a client registered inside the initializer
  // may be the discarded one (#324 review): sign-out then cleared an empty client.
  it('clears the client the app renders under StrictMode', () => {
    const client = mountClient({ strict: true });
    expect(cachedKeys(client)).not.toEqual([]);
    act(() => clearActiveQueryClient());
    expect(cachedKeys(client)).toEqual([]);
  });

  it('keeps only the public forum reads under StrictMode', () => {
    const client = mountClient({ strict: true });
    act(() => clearActiveQueryClient({ scope: 'keepPublicForumReads' }));
    expect(cachedKeys(client)).toEqual(
      [
        JSON.stringify(['forum', 'replies', 'list']),
        JSON.stringify(['forum', 'topics', 'bySlug']),
        JSON.stringify(['forum', 'topics', 'list']),
      ].sort(),
    );
  });

  it('drops the notification queries of the rendered client under StrictMode', () => {
    const client = mountClient({ strict: true });
    act(() => clearNotificationCache());
    expect(cachedKeys(client)).not.toContain(JSON.stringify(['notifications', 'unreadCount']));
    expect(cachedKeys(client)).toContain(JSON.stringify(['auth', 'me']));
  });

  it('does not touch an unmounted client', () => {
    const grabbed: { client: QueryClient | null } = { client: null };
    function Grab() {
      grabbed.client = useQueryClient();
      return null;
    }
    const view = render(
      <StrictMode>
        <TrpcProvider>
          <Grab />
        </TrpcProvider>
      </StrictMode>,
    );
    const mounted = grabbed.client;
    if (!mounted) throw new Error('QueryClient did not mount');
    mounted.setQueryData(KEYS.me, { seeded: true });
    view.unmount();
    act(() => clearActiveQueryClient());
    expect(mounted.getQueryData(KEYS.me)).toEqual({ seeded: true });
  });
});
