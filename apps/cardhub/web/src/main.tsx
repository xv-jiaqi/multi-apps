import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { appRoutes } from './app';
import { ErrorBoundary } from './components/error-boundary';
import { captureSentryException, startSentry } from './lib/sentry';
import { listenForCrossTabSessionChanges } from './lib/session-cross-tab';
import { TrpcProvider } from './lib/trpc';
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
