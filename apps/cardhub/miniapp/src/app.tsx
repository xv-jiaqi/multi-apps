import { useEffect, type PropsWithChildren } from 'react';
import { reaction } from 'mobx';
import Taro from '@tarojs/taro';
import { rootStore, StoreProvider } from './stores/root-store';
import { applyTabBarLabels } from './lib/apply-tab-bar-labels';
import { isWebEnv } from './lib/env';
import { bindHtmlLang } from './lib/html-lang';
import { miniappVisit } from './lib/miniapp-visit';
import {
  refreshMiniappSession,
  retryMiniappSessionOnShow,
  watchMiniappNetworkForSession,
} from './lib/session-refresh-miniapp';
import './app.scss';

/**
 * Miniapp entry. Wraps every page with the MobX RootStore provider so pages
 * can call `useStores()` to read LocaleStore / SessionStore. Provider
 * placement matters: `App` is rendered *outside* every page's lifecycle in
 * the Taro runtime, so the provider persists across page transitions.
 *
 * <html lang> follows the locale on H5 only (CH-251): miniapp runtimes have
 * no real `<html>` element. Pages read `locale.locale` directly via MobX
 * observer. Tab labels are native, so they follow the locale through
 * `Taro.setTabBarItem`.
 */
function App({ children }: PropsWithChildren) {
  useEffect(
    () => reaction(() => rootStore.locale.locale, applyTabBarLabels, { fireImmediately: true }),
    [],
  );
  useEffect(
    () =>
      isWebEnv() && typeof document !== 'undefined'
        ? bindHtmlLang({ locale: rootStore.locale, root: document.documentElement })
        : undefined,
    [],
  );
  useEffect(
    () =>
      reaction(
        () => rootStore.session.isAuthenticated,
        (authenticated) => {
          if (authenticated) {
            void miniappVisit.reportVisit();
            return;
          }
          miniappVisit.reset();
        },
      ),
    [],
  );
  Taro.useLaunch(() => {
    void miniappVisit.reportVisit();
    watchMiniappNetworkForSession();
    void refreshMiniappSession();
  });
  Taro.useDidShow(() => {
    applyTabBarLabels();
    retryMiniappSessionOnShow();
    void miniappVisit.reportVisit();
  });
  return <StoreProvider value={rootStore}>{children}</StoreProvider>;
}

export default App;
