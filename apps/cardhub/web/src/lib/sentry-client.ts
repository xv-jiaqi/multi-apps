/**
 * The only Sentry exports the app uses. `import('@sentry/react')` keeps every
 * export of the package (Replay, Feedback, canvas: about 300 KB more), because a
 * dynamic import cannot be tree-shaken. Importing this module instead lets the
 * bundler drop what is not re-exported here.
 */
export { init, captureException } from '@sentry/react';
