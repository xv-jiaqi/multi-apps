import { useEffect, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useStores } from '../stores/root-store';
import { bindSessionRefresh } from '../lib/session-refresh';
import { trpc } from '../lib/trpc';

export const AuthBootstrap = observer(function AuthBootstrap() {
  const { session } = useStores();
  const token = session.token;

  const me = trpc.auth.me.useQuery(undefined, {
    enabled: !!token,
    retry: false,
    // Same as the global default: a ban or unban shows up within about 30 s,
    // on the next window focus or remount after the data goes stale.
    staleTime: 30_000,
  });
  const refetchMe = me.refetch;

  useEffect(() => bindSessionRefresh(() => void refetchMe()), [refetchMe]);

  // auth.me is cached under one key for every token. When the token changes
  // without a sign-out (logging in as someone else on /login, or a new token
  // after a password change), the cached result belongs to the previous
  // token. Remember when that happened and ask again for the current token;
  // until a result fetched after the switch arrives, nothing is written back.
  // Detected during render, not in an effect: the effect below runs in the
  // same commit as the token change and would otherwise still see the old
  // cached result as writable.
  const [seenToken, setSeenToken] = useState(token);
  const [switchedAt, setSwitchedAt] = useState<number | null>(null);
  if (seenToken !== token) {
    setSeenToken(token);
    if (seenToken !== null && token !== null) setSwitchedAt(Date.now());
  }
  useEffect(() => {
    if (switchedAt !== null) void refetchMe();
  }, [switchedAt, refetchMe]);

  const freshForToken = switchedAt === null || me.dataUpdatedAt > switchedAt;

  useEffect(() => {
    if (!freshForToken) return;
    if (token && me.data) {
      // A request sent with the previous token can still land after the
      // switch; its user is not the one who signed in with the new token.
      if (switchedAt !== null && session.user && me.data.id !== session.user.id) return;
      session.signIn(token, me.data);
      session.markSessionRefreshed();
    }
  }, [me.data, session, token, freshForToken, switchedAt]);

  return null;
});
