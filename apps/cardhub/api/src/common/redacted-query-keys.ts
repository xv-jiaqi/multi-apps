/**
 * Query parameter names that must not reach a log line or a Sentry event.
 * `input` is the tRPC GET payload; `signature`, `timestamp`, `nonce` and
 * `echostr` are the WeChat callback's signed query, replayable for 300 s
 * (CH-254). `msg_signature` is the secure-mode signature over the encrypted
 * body, equally replayable, and `openid` identifies a WeChat user (CH-257).
 * The Caddy access log keeps the same list (deploy/edge/Caddyfile).
 *
 * No imports on purpose: main.ts loads Sentry's options before any other
 * module, so this file must not pull anything in.
 */
export const REDACTED_QUERY_KEYS: readonly string[] = [
  'input',
  'token',
  'code',
  'access_token',
  'refresh_token',
  'id_token',
  'reset_token',
  'signature',
  'timestamp',
  'nonce',
  'echostr',
  // S3 presigned URL query (CH-208). Matched case-insensitively.
  'x-amz-signature',
  'x-amz-credential',
  'x-amz-security-token',
  'msg_signature',
  'openid',
];
