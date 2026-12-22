import { loadLocale, type Locale } from '@repo/shared';
import type { LocaleStore } from '@repo/stores';
import { captureSentryException } from './sentry';

/**
 * Switches once the new locale's copy is registered, so no frame shows raw
 * keys. If the copy cannot load (offline, or a deploy replaced the chunk), the
 * page stays in the current language.
 */
export async function switchLocale({
  store,
  locale,
}: {
  store: LocaleStore;
  locale: Locale;
}): Promise<void> {
  try {
    await loadLocale(locale);
  } catch (error) {
    captureSentryException(error, { stage: 'switchLocale', locale });
    return;
  }
  store.setLocale(locale);
}

/** Starts the download when the reader points at or focuses the switch. */
export function prefetchLocale(locale: Locale): void {
  loadLocale(locale).catch(() => undefined);
}
