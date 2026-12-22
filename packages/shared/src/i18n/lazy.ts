import type { Locale } from '../constants';
import { registerDictionary, type Dictionary } from './core';

export * from './core';

// Web entry (see packages/shared/src/web.ts): zh-CN copy is bundled, en-US is a
// separate chunk. Admin copy is registered by the admin route chunks from
// `@repo/shared/i18n-admin`; it must not be re-exported from here, or the
// bundler puts it back next to the entry.
const loaders: { readonly [L in Locale]?: () => Promise<Dictionary> } = {
  'en-US': () => import('./en-us').then((module) => module.enUS),
};

const loads = new Map<Locale, Promise<void>>();

/**
 * Registers the copy for `locale` before the caller renders in it. Resolves at
 * once for bundled locales and on later calls. A failed load is forgotten so
 * the next call tries again.
 */
export function loadLocale(locale: Locale): Promise<void> {
  const load = loaders[locale];
  if (!load) return Promise.resolve();
  const existing = loads.get(locale);
  if (existing) return existing;
  const started = load().then((dictionary) => {
    registerDictionary(locale, dictionary);
  });
  loads.set(locale, started);
  started.catch(() => {
    loads.delete(locale);
  });
  return started;
}
