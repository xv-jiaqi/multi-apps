import { SUPPORTED_LOCALES, type Locale } from '../constants';
import { adminDictionaries } from './admin';
import { registerDictionary } from './core';
import { enUS } from './en-us';

export * from './core';

// Full entry: every locale and the admin copy are registered on import, so
// t() works synchronously. The miniapp, native, API and all tests use this
// entry through the `@repo/shared` barrel. The web build uses ./lazy.ts.
registerDictionary('en-US', enUS);
for (const locale of SUPPORTED_LOCALES) {
  registerDictionary(locale, adminDictionaries[locale]);
}

/** Same signature as the web build's on-demand loader. Everything is already registered here. */
export const loadLocale = (_locale: Locale): Promise<void> => Promise.resolve();
