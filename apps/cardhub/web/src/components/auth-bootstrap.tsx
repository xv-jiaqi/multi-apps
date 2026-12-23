import { useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { useStores } from '../stores/root-store';
import { bindSessionRefresh } from '../lib/session-refresh';
import { trpc } from '../lib/trpc';

/**
 * Cache discriminator for auth.me. The procedure accepts an optional
 * `{ token }` input that the API ignores, so putting a digest of the current
 * token there gives every token its own cache entry and its own in-flight
 * request, without sending the token itself in the URL. Two independent
 * 32-bit hashes keep accidental collisions negligible.
 */
export function authMeCacheKey(token: string): string {
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    fnv = Math.imul(fnv ^ code, 0x01000193) >>> 0;
    djb = (Math.imul(djb, 33) ^ code) >>> 0;
  }
  return `${fnv.toString(16).padStart(8, '0')}${djb.toString(16).padStart(8, '0')}`;
}

export const AuthBootstrap = observer(function AuthBootstrap() {
  const { session } = useStores();
  const token = session.token;

  // auth.me used to be cached under one key for every token. Logging in as
  // someone else on /login without signing out then reused the previous
  // token's cached result, or its still in-flight request, and wrote that
  // user back into the session with the new token. Keying by the token
  // means me.data always belongs to the token that is signed in now.
  const me = trpc.auth.me.useQuery(token ? { token: authMeCacheKey(token) } : undefined, {
    enabled: !!token,
    retry: false,
    // Same as the global default: a ban or unban shows up within about 30 s,
    // on the next window focus or remount after the data goes stale.
    staleTime: 30_000,
  });
  const refetchMe = me.refetch;

  useEffect(() => bindSessionRefresh(() => void refetchMe()), [refetchMe]);

  useEffect(() => {
    if (token && me.data) {
      session.signIn(token, me.data);
      session.markSessionRefreshed();
    }
  }, [me.data, session, token]);

  return null;
});
