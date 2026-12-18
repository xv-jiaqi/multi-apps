import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

export const MAIL_EMAIL_SHORT_WINDOW_MS = 60_000;
export const MAIL_EMAIL_SHORT_LIMIT = 1;
export const MAIL_EMAIL_HOUR_WINDOW_MS = 60 * 60_000;
export const MAIL_EMAIL_HOUR_LIMIT = 5;
export const MAIL_IP_HOUR_WINDOW_MS = 60 * 60_000;
export const MAIL_IP_HOUR_LIMIT = 20;

export type MailRateLimitVerdict = 'allowed' | 'limited' | 'unavailable';

const PREFIX = 'cardhub:mailrl:v1:';

/**
 * INCR and PEXPIRE in one step, so a failure between them cannot leave a key
 * without expiry. A key that somehow has no expiry gets one too.
 */
const HIT_SCRIPT = [
  "local count = redis.call('INCR', KEYS[1])",
  "if count == 1 or redis.call('PTTL', KEYS[1]) < 0 then",
  "  redis.call('PEXPIRE', KEYS[1], ARGV[1])",
  'end',
  'return count',
].join('\n');

const REFUND_SCRIPT = [
  "local count = tonumber(redis.call('GET', KEYS[1]) or '0')",
  'if count > 0 then',
  "  redis.call('DECR', KEYS[1])",
  'end',
  'return count',
].join('\n');

/**
 * Fixed windows in Redis (INCR, PEXPIRE on the first hit). Email buckets are
 * shared by verification and reset for the same address and store only a
 * hash of the address. Redis errors return `unavailable`; callers do not send.
 */
@Injectable()
export class MailRateLimiter {
  constructor(private readonly redis: RedisService) {}

  async hitIp(ip: string): Promise<MailRateLimitVerdict> {
    return this.hit(`${PREFIX}ip:${ip}`, MAIL_IP_HOUR_LIMIT, MAIL_IP_HOUR_WINDOW_MS);
  }

  async hitEmail(email: string): Promise<MailRateLimitVerdict> {
    const key = createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
    const short = await this.hit(
      `${PREFIX}email60:${key}`,
      MAIL_EMAIL_SHORT_LIMIT,
      MAIL_EMAIL_SHORT_WINDOW_MS,
    );
    if (short !== 'allowed') return short;
    return this.hit(`${PREFIX}email1h:${key}`, MAIL_EMAIL_HOUR_LIMIT, MAIL_EMAIL_HOUR_WINDOW_MS);
  }

  /**
   * Gives back one hit of the per-email 60 s window, after a failed explicit send.
   * The 1-hour per-email and per-IP counters are deliberately not refunded: if
   * someone makes sending fail on purpose, the hourly caps must still stop them
   * and cannot be worn down by repeated failures.
   */
  async refundEmailShortWindow(email: string): Promise<void> {
    const key = createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
    try {
      await this.redis.sendCommand(['EVAL', REFUND_SCRIPT, '1', PREFIX + 'email60:' + key]);
    } catch {
      // Best effort: the window expires on its own within 60 s.
    }
  }

  private async hit(key: string, limit: number, windowMs: number): Promise<MailRateLimitVerdict> {
    try {
      const count = await this.redis.sendCommand(['EVAL', HIT_SCRIPT, '1', key, String(windowMs)]);
      if (typeof count !== 'number') return 'unavailable';
      return count > limit ? 'limited' : 'allowed';
    } catch {
      return 'unavailable';
    }
  }
}
