import { useEffect } from 'react';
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

  useEffect(() => {
    if (token && me.data) {
      session.signIn(token, me.data);
      session.markSessionRefreshed();
    }
  }, [me.data, session, token]);

  return null;
});
