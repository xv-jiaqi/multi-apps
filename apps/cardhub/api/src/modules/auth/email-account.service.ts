import { Injectable, Logger } from '@nestjs/common';
import { TRPCError } from '@trpc/server';
import { APP_ERROR_CODES, t } from '@repo/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { resolvePublicWebOrigin } from '../seo/public-web-origin';
import { hashPassword } from './password-hash';
import { passwordPrehashWriteEnabled } from '../../config/env.validation';
import {
  createEmailToken,
  emailTokenExpiresAt,
  emailTokenHashEquals,
  hashEmailToken,
  type EmailTokenPurpose,
} from './email-token';
import {
  LogMailTransport,
  buildMailLink,
  mailLocaleFromAcceptLanguage,
  readMailTransportConfig,
  type MailTransport,
} from './mail-transport';
import { MailRateLimiter } from './mail-rate-limiter';

type EnvMap = Readonly<Record<string, string | undefined>>;

export type EmailAccountDeps = {
  env?: () => EnvMap;
  now?: () => Date;
  newToken?: () => string;
  transport?: MailTransport;
};

export function emailTokenInvalid(): TRPCError {
  return new TRPCError({
    code: 'BAD_REQUEST',
    message: t('zh-CN', 'error.app.EMAIL_TOKEN_INVALID'),
    cause: { appCode: APP_ERROR_CODES.EMAIL_TOKEN_INVALID },
  });
}

function mailNotConfigured(): TRPCError {
  return new TRPCError({
    code: 'SERVICE_UNAVAILABLE',
    message: t('zh-CN', 'error.app.MAIL_NOT_CONFIGURED'),
    cause: { appCode: APP_ERROR_CODES.MAIL_NOT_CONFIGURED },
  });
}

function tooManyRequests(): TRPCError {
  return new TRPCError({
    code: 'TOO_MANY_REQUESTS',
    message: t('zh-CN', 'error.app.TOO_MANY_REQUESTS'),
    cause: { appCode: APP_ERROR_CODES.TOO_MANY_REQUESTS },
  });
}

@Injectable()
export class EmailAccountService {
  private readonly logger = new Logger(EmailAccountService.name);
  private readonly logTransport = new LogMailTransport();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** Test hook: mails handed to the log transport. Empty outside NODE_ENV=test. */
  recordedMails() {
    return this.logTransport.recordedMessages();
  }

  clearRecordedMails(): void {
    this.logTransport.clearRecorded();
  }

  private limiter(): MailRateLimiter {
    return new MailRateLimiter(this.redis);
  }

  private webOrigin(env: EnvMap): string {
    return resolvePublicWebOrigin({
      publicWebOrigin: env.PUBLIC_WEB_ORIGIN,
      corsOrigin: env.CORS_ORIGIN,
      nodeEnv: env.NODE_ENV,
    });
  }

  private async deliver(
    transport: MailTransport,
    to: string,
    purpose: EmailTokenPurpose,
    token: string,
    expiresAt: Date,
    locale: ReturnType<typeof mailLocaleFromAcceptLanguage>,
    env: EnvMap,
  ): Promise<boolean> {
    try {
      await transport.send({
        to,
        purpose,
        link: buildMailLink(this.webOrigin(env), purpose, token),
        expiresAt,
        locale,
      });
      return true;
    } catch {
      // Never include the link or the address in the error path.
      this.logger.warn(`mail delivery failed: purpose=${purpose}`);
      return false;
    }
  }

  /** Stores a new token without touching older ones. Committed only after the mail is sent. */
  private async createPending(
    userId: string,
    purpose: EmailTokenPurpose,
    now: Date,
    newToken: () => string,
  ) {
    const token = newToken();
    const expiresAt = emailTokenExpiresAt(now);
    const row = await this.prisma.emailToken.create({
      data: { userId, purpose, tokenHash: hashEmailToken(token), expiresAt },
      select: { id: true },
    });
    return { id: row.id, token, expiresAt };
  }

  /** Marks older unused tokens of the same purpose as used, keeping the newly delivered one. */
  private async retireOlder(userId: string, purpose: EmailTokenPurpose, keepId: string) {
    const keep = await this.prisma.emailToken.findUnique({
      where: { id: keepId },
      select: { createdAt: true },
    });
    if (!keep) return;
    // Older means created earlier, or in the same millisecond (createdAt is
    // TIMESTAMP(3)) with a smaller id. The order is total, so of two tokens
    // created in the same millisecond exactly one can retire the other, and a
    // slower send never retires a token created after it.
    await this.prisma.emailToken.updateMany({
      where: {
        userId,
        purpose,
        usedAt: null,
        id: { not: keepId },
        OR: [
          { createdAt: { lt: keep.createdAt } },
          { createdAt: keep.createdAt, id: { lt: keepId } },
        ],
      },
      data: { usedAt: new Date() },
    });
  }

  /**
   * AC310-9: after a successful send, older tokens of the same user and purpose
   * are retired and this one stays valid. After a failed send only this token is
   * retired, so an older link that was delivered keeps working until it expires.
   * Tokens created after this request are left alone, so a slower earlier send
   * cannot retire a newer link.
   */
  private async settleDelivery(
    pending: { id: string },
    userId: string,
    purpose: EmailTokenPurpose,
    delivered: boolean,
  ): Promise<void> {
    // Both writes are idempotent, so one retry covers a transient database error.
    // If the retry fails too, the error propagates to the caller, which logs it.
    try {
      await this.settleDeliveryOnce(pending, userId, purpose, delivered);
    } catch {
      this.logger.warn(`mail token bookkeeping failed, retrying once: purpose=${purpose}`);
      await this.settleDeliveryOnce(pending, userId, purpose, delivered);
    }
  }

  private async settleDeliveryOnce(
    pending: { id: string },
    userId: string,
    purpose: EmailTokenPurpose,
    delivered: boolean,
  ): Promise<void> {
    if (delivered) {
      await this.retireOlder(userId, purpose, pending.id);
      return;
    }
    await this.prisma.emailToken.updateMany({
      where: { id: pending.id, usedAt: null },
      data: { usedAt: new Date() },
    });
  }

  async requestEmailVerification(input: {
    userId: string;
    ip: string;
    acceptLanguage: string | undefined;
    deps?: EmailAccountDeps;
  }): Promise<{ ok: true }> {
    const deps = input.deps ?? {};
    const env = (deps.env ?? (() => process.env))();
    const now = (deps.now ?? (() => new Date()))();
    if (!readMailTransportConfig(env).delivers) throw mailNotConfigured();

    const limiter = this.limiter();
    const ipVerdict = await limiter.hitIp(input.ip);
    if (ipVerdict !== 'allowed') throw tooManyRequests();

    const user = await this.prisma.user.findUnique({
      where: { id: input.userId },
      select: { id: true, email: true, emailVerifiedAt: true },
    });
    if (!user) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: '凭据无效或已过期',
        cause: { appCode: APP_ERROR_CODES.UNAUTHORIZED },
      });
    }
    if (user.emailVerifiedAt !== null) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: t('zh-CN', 'error.app.ALREADY_VERIFIED'),
        cause: { appCode: APP_ERROR_CODES.ALREADY_VERIFIED },
      });
    }
    const emailVerdict = await limiter.hitEmail(user.email);
    if (emailVerdict !== 'allowed') throw tooManyRequests();

    // Explicit request: the mail must be sent before anything is committed.
    // On failure the older token stays valid and the 60 s slot is given back.
    const pending = await this.createPending(
      user.id,
      'VERIFY_EMAIL',
      now,
      deps.newToken ?? createEmailToken,
    );
    const delivered = await this.deliver(
      deps.transport ?? this.logTransport,
      user.email,
      'VERIFY_EMAIL',
      pending.token,
      pending.expiresAt,
      mailLocaleFromAcceptLanguage(input.acceptLanguage),
      env,
    );
    if (!delivered) {
      await this.settleDelivery(pending, user.id, 'VERIFY_EMAIL', false);
      await limiter.refundEmailShortWindow(user.email);
      throw new TRPCError({
        code: 'SERVICE_UNAVAILABLE',
        message: t('zh-CN', 'error.app.MAIL_SEND_FAILED'),
        cause: { appCode: APP_ERROR_CODES.MAIL_SEND_FAILED },
      });
    }
    await this.settleDelivery(pending, user.id, 'VERIFY_EMAIL', true);
    return { ok: true };
  }

  async requestPasswordReset(input: {
    email: string;
    ip: string;
    acceptLanguage: string | undefined;
    deps?: EmailAccountDeps;
  }): Promise<{ ok: true }> {
    const deps = input.deps ?? {};
    const env = (deps.env ?? (() => process.env))();
    const now = (deps.now ?? (() => new Date()))();
    if (!readMailTransportConfig(env).delivers) throw mailNotConfigured();

    const limiter = this.limiter();
    const ipVerdict = await limiter.hitIp(input.ip);
    if (ipVerdict !== 'allowed') {
      this.logger.warn(`password reset not sent: ip limit ${ipVerdict}`);
      return { ok: true };
    }

    const email = input.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true },
    });
    // Count every address, known or not, so the limit itself reveals nothing.
    const emailVerdict = await limiter.hitEmail(email);
    // Same work whether or not the account exists.
    const decoy = (deps.newToken ?? createEmailToken)();
    hashEmailToken(decoy);
    if (emailVerdict !== 'allowed' || !user) {
      if (emailVerdict !== 'allowed') {
        this.logger.warn(`password reset not sent: email limit ${emailVerdict}`);
      }
      return { ok: true };
    }

    const pending = await this.createPending(
      user.id,
      'RESET_PASSWORD',
      now,
      deps.newToken ?? createEmailToken,
    );
    // Not awaited: delivery time must not reveal whether the account exists.
    // deliver() catches transport errors itself. Older tokens are retired only
    // in the completion callback, after the send succeeded (AC310-9).
    void this.deliver(
      deps.transport ?? this.logTransport,
      user.email,
      'RESET_PASSWORD',
      pending.token,
      pending.expiresAt,
      mailLocaleFromAcceptLanguage(input.acceptLanguage),
      env,
    )
      .then((delivered) => this.settleDelivery(pending, user.id, 'RESET_PASSWORD', delivered))
      .catch(() => {
        this.logger.warn('password reset token bookkeeping failed after delivery');
      });
    return { ok: true };
  }

  /**
   * CH-310 In 7: best effort after a successful registration. Never throws.
   * Counts against the same per-email send limit as the request endpoints.
   */
  async sendVerificationAfterRegister(input: {
    userId: string;
    email: string;
    acceptLanguage: string | undefined;
    deps?: EmailAccountDeps;
  }): Promise<void> {
    try {
      const deps = input.deps ?? {};
      const env = (deps.env ?? (() => process.env))();
      const now = (deps.now ?? (() => new Date()))();
      if (!readMailTransportConfig(env).delivers) return;
      const emailVerdict = await this.limiter().hitEmail(input.email);
      if (emailVerdict !== 'allowed') {
        this.logger.warn(`verification mail after register not sent: email limit ${emailVerdict}`);
        return;
      }
      const pending = await this.createPending(
        input.userId,
        'VERIFY_EMAIL',
        now,
        deps.newToken ?? createEmailToken,
      );
      const delivered = await this.deliver(
        deps.transport ?? this.logTransport,
        input.email,
        'VERIFY_EMAIL',
        pending.token,
        pending.expiresAt,
        mailLocaleFromAcceptLanguage(input.acceptLanguage),
        env,
      );
      await this.settleDelivery(pending, input.userId, 'VERIFY_EMAIL', delivered);
    } catch {
      this.logger.warn('verification mail after register not sent: unexpected error');
    }
  }

  private async claim(
    token: string,
    purpose: EmailTokenPurpose,
    at: Date,
  ): Promise<{ id: string; userId: string }> {
    const computed = hashEmailToken(token);
    const row = await this.prisma.emailToken.findUnique({
      where: { tokenHash: computed },
      select: {
        id: true,
        userId: true,
        purpose: true,
        tokenHash: true,
        usedAt: true,
        expiresAt: true,
      },
    });
    if (
      !row ||
      !emailTokenHashEquals(row.tokenHash, computed) ||
      row.purpose !== purpose ||
      row.usedAt !== null ||
      row.expiresAt.getTime() <= at.getTime()
    ) {
      throw emailTokenInvalid();
    }
    return { id: row.id, userId: row.userId };
  }

  async verifyEmail(token: string, deps: EmailAccountDeps = {}): Promise<{ ok: true }> {
    const now = (deps.now ?? (() => new Date()))();
    const found = await this.claim(token, 'VERIFY_EMAIL', now);
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.emailToken.updateMany({
        where: { id: found.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) throw emailTokenInvalid();
      await tx.user.updateMany({
        where: { id: found.userId, emailVerifiedAt: null },
        data: { emailVerifiedAt: now },
      });
    });
    return { ok: true };
  }

  async resetPassword(
    token: string,
    newPassword: string,
    deps: EmailAccountDeps = {},
  ): Promise<{ ok: true }> {
    const now = (deps.now ?? (() => new Date()))();
    const found = await this.claim(token, 'RESET_PASSWORD', now);
    const hashed = await hashPassword(newPassword, {
      prehash: passwordPrehashWriteEnabled(process.env),
    });
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.emailToken.updateMany({
        where: { id: found.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) throw emailTokenInvalid();
      const user = await tx.user.findUnique({
        where: { id: found.userId },
        select: { emailVerifiedAt: true },
      });
      if (!user) throw emailTokenInvalid();
      await tx.user.update({
        where: { id: found.userId },
        data: {
          password: hashed,
          tokenVersion: { increment: 1 },
          passwordChangeRecommended: false,
          ...(user.emailVerifiedAt === null ? { emailVerifiedAt: now } : {}),
        },
      });
      await tx.emailToken.updateMany({
        where: { userId: found.userId, purpose: 'RESET_PASSWORD', usedAt: null },
        data: { usedAt: now },
      });
    });
    return { ok: true };
  }
}
