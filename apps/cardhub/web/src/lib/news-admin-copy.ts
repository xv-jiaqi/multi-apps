import { dictionaries, SUPPORTED_LOCALES } from '@repo/shared';
import { newsAdminCopy } from '@repo/shared/i18n-news-admin';

// News admin copy ships with the lazy news route chunks (/admin/news*, and
// /news/:slug for the draft preview), not with the entry. Import the subpath,
// never the barrel: the full entry registers this copy, the web barrel does not.
for (const locale of SUPPORTED_LOCALES) {
  Object.assign(dictionaries[locale], newsAdminCopy[locale]);
}
