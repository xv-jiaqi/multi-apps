import type { EarlyStore } from '../early/early-start';

declare global {
  interface Window {
    __CARDHUB_CONFIG__?: {
      TRPC_URL?: string;
      SENTRY_DSN?: string;
      SENTRY_ENVIRONMENT?: string;
      GIT_SHA?: string;
    };
    /** CH-255 A: requests started before the entry ran. */
    __CARDHUB_EARLY__?: EarlyStore;
  }
}
