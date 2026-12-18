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

  private async hit(key: string, limit: number, windowMs: number): Promise<MailRateLimitVerdict> {
    try {
      const count = await this.redis.sendCommand(['INCR', key]);
      if (typeof count !== 'number') return 'unavailable';
      if (count === 1) await this.redis.sendCommand(['PEXPIRE', key, String(windowMs)]);
      return count > limit ? 'limited' : 'allowed';
    } catch {
      return 'unavailable';
    }
  }
}
