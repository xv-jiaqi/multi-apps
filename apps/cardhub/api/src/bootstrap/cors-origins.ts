/**
 * CORS allowlist (item 30, CH-303). `CORS_ORIGIN` is a comma-separated list and a
 * request origin is allowed only when it equals one entry exactly, so custom
 * scheme origins such as `tauri://localhost` are matched whole and look-alike
 * origins (`https://tauri.localhost.evil.com`, different case, trailing slash)
 * are rejected.
 */
export function parseCorsOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function isCorsOriginAllowed(
  allowed: readonly string[],
  origin: string | undefined,
): boolean {
  return origin !== undefined && origin !== '' && allowed.includes(origin);
}
