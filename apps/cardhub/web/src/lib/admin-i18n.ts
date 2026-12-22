import { registerDictionary, SUPPORTED_LOCALES } from '@repo/shared';
import { adminDictionaries } from '@repo/shared/i18n-admin';

// Admin copy ships with the admin route chunks (every admin page imports
// AdminGate, which imports this), not with the entry. Import the subpath, never
// the barrel: a barrel re-export would pull this copy back next to the entry.
for (const locale of SUPPORTED_LOCALES) {
  registerDictionary(locale, adminDictionaries[locale]);
}
