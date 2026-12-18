import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const EMAIL_TOKEN_TTL_MS = 15 * 60_000;
export const EMAIL_TOKEN_BYTES = 32;

export type EmailTokenPurpose = 'VERIFY_EMAIL' | 'RESET_PASSWORD';

/** 32 random bytes, base64url. Only its sha256 is stored. */
export function createEmailToken(): string {
  return randomBytes(EMAIL_TOKEN_BYTES).toString('base64url');
}

export function hashEmailToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function emailTokenExpiresAt(now: Date): Date {
  return new Date(now.getTime() + EMAIL_TOKEN_TTL_MS);
}

/** Constant-time comparison of two sha256 hex digests. */
export function emailTokenHashEquals(stored: string, computed: string): boolean {
  const a = Buffer.from(stored, 'hex');
  const b = Buffer.from(computed, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}
