/**
 * Request and response headers that carry a session or a shared secret.
 * Lower-case; callers match against the lower-cased header name.
 *
 * One list for the API request log (bootstrap/http-logger.ts) and for Sentry
 * (common/sentry-options.ts). The Caddy log filter (`cardhub_log_filter` in
 * deploy/edge/Caddyfile) deletes the same request headers plus Referer, which
 * is not a credential; common/credential-headers.spec.ts keeps the two in step.
 * A new authentication header goes on this list and in the Caddyfile.
 *
 * - `x-callback-token`: the WeChat media-check callback's shared token; in
 *   secure mode it keys msg_signature.
 * - `x-api-key`: nothing in Cardhub sends it today; listed so a future
 *   client or a probe cannot put a key in a log.
 *
 * No imports on purpose: main.ts loads Sentry's options before any other
 * module, so this file must not pull anything in.
 */
export const CREDENTIAL_HEADERS: readonly string[] = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-callback-token',
];
