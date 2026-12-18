import './configure-zod';
import { SUPPORTED_LOCALES } from './constants';
import { dictionaries } from './i18n';
import { newsAdminCopy } from './i18n/news-admin';

// Full entry: the news admin copy is registered on import (see ./i18n/news-admin.ts).
for (const locale of SUPPORTED_LOCALES) {
  Object.assign(dictionaries[locale], newsAdminCopy[locale]);
}

export * from './constants';
export * from './zod';
export * from './i18n';
export * from './utils';
export * from './catalog-import';
export * from './card-number-order';
export * from './card-number-normalize';
export * from './card-attribute-label';
export * from './print-run';
export * from './card-rarity-code';
export * from './series-detail-card-list';
