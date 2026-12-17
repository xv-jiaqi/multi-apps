// Web build barrel (apps/cardhub/web/vite.config.ts aliases `@repo/shared` here).
// Same exports as ./index.ts, but i18n loads en-US on demand and leaves the
// admin copy to the admin route chunks. web.test.ts keeps the two in step.
import './configure-zod';

export * from './constants';
export * from './zod';
export * from './i18n/lazy';
export * from './utils';
export * from './catalog-import';
export * from './card-number-order';
export * from './card-number-normalize';
export * from './card-attribute-label';
export * from './print-run';
export * from './card-rarity-code';
export * from './series-detail-card-list';
