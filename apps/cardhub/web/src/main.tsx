import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { runInAction } from 'mobx';
import { DEFAULT_LOCALE, loadLocale } from '@repo/shared';
import { appRoutes } from './app';
import { ErrorBoundary } from './components/error-boundary';
import { captureSentryException, startSentry } from './lib/sentry';
import { listenForCrossTabSessionChanges } from './lib/session-cross-tab';
import { TrpcProvider } from './lib/trpc';
import { rootStore } from './stores/root-store';
import './styles/globals.css';

// Sentry loads in its own chunk when the page is idle or at the first error;
// errors before that are queued (CH-255 B). No DSN: nothing loads.
void startSentry();

listenForCrossTabSessionChanges();

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root container #root not found');
}

// Surface a11y issues to the developer console during local dev only. Real
// users never load axe-core (production bundle excludes the import via the
// dynamic-import-on-DEV branch below).
if (import.meta.env.DEV) {
  void Promise.all([import('react'), import('react-dom'), import('@axe-core/react')]).then(
    ([React, ReactDOM, axeMod]) => {
      const axe = (axeMod as { default: (r: unknown, rd: unknown, n: number) => void }).default;
      axe(React, ReactDOM, 1000);
    },
  );
}

const router = createBrowserRouter(appRoutes);

const render = () =>
  createRoot(container).render(
    <StrictMode>
      <ErrorBoundary
        onError={(error, info) => {
          captureSentryException(error, {
            componentStack: info.componentStack ?? '',
          });
        }}
      >
        <TrpcProvider>
          <RouterProvider router={router} />
        </TrpcProvider>
      </ErrorBoundary>
    </StrictMode>,
  );

// en-US copy is its own chunk (early-start preloads it when en-US is stored).
// Render only once the stored locale's copy is registered, so the first frame
// never shows Chinese or raw keys to an English reader.
loadLocale(rootStore.locale.locale).then(render, (error: unknown) => {
  captureSentryException(error, { stage: 'loadLocale', locale: rootStore.locale.locale });
  // Chinese for this visit only: the stored choice stays, the next load retries.
  runInAction(() => {
    rootStore.locale.locale = DEFAULT_LOCALE;
  });
  render();
});
