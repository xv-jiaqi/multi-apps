import { Logger } from '@nestjs/common';
import type { EmailTokenPurpose } from './email-token';

export const MAIL_TRANSPORT_ENV = 'MAIL_TRANSPORT';

export type MailLocale = 'zh-CN' | 'en-US';

export type MailMessage = {
  to: string;
  purpose: EmailTokenPurpose;
  /** Full link including the token. Never logged by the log transport. */
  link: string;
  expiresAt: Date;
  locale: MailLocale;
};

export interface MailTransport {
  readonly name: string;
  send(message: MailMessage): Promise<void>;
}

type EnvMap = Readonly<Record<string, string | undefined>>;

export type MailTransportConfig =
  | { kind: 'log'; delivers: true }
  | { kind: 'log'; delivers: false; reason: 'production' | 'unknown-transport' };

/**
 * MAIL_TRANSPORT selects the transport. Default and only implemented value:
 * `log`. In production the log transport does not deliver, so the request
 * endpoints answer MAIL_NOT_CONFIGURED. An unknown value is treated the same
 * way in production and as the dev log transport elsewhere.
 */
export function readMailTransportConfig(env: EnvMap): MailTransportConfig {
  const raw = (env[MAIL_TRANSPORT_ENV] ?? '').trim().toLowerCase();
  const known = raw === '' || raw === 'log';
  const production = (env.NODE_ENV ?? '').trim() === 'production';
  if (production) {
    return { kind: 'log', delivers: false, reason: known ? 'production' : 'unknown-transport' };
  }
  return { kind: 'log', delivers: true };
}

/** `a***@example.com`: never the full local part. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return '***';
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

const SUBJECTS: Record<MailLocale, Record<EmailTokenPurpose, string>> = {
  'zh-CN': { VERIFY_EMAIL: '验证你的 Cardhub 邮箱', RESET_PASSWORD: '重置你的 Cardhub 密码' },
  'en-US': {
    VERIFY_EMAIL: 'Verify your Cardhub email',
    RESET_PASSWORD: 'Reset your Cardhub password',
  },
};

export function renderMailText(message: Pick<MailMessage, 'purpose' | 'link' | 'locale'>): string {
  const { purpose, link, locale } = message;
  if (locale === 'en-US') {
    return purpose === 'VERIFY_EMAIL'
      ? `Open this link within 15 minutes to verify your email:\n${link}\n\nIf you did not request this, ignore this email.`
      : `Open this link within 15 minutes to reset your password:\n${link}\n\nIf you did not request this, ignore this email.`;
  }
  return purpose === 'VERIFY_EMAIL'
    ? `请在 15 分钟内打开以下链接验证邮箱：\n${link}\n\n如果不是你本人操作，请忽略这封邮件。`
    : `请在 15 分钟内打开以下链接重置密码：\n${link}\n\n如果不是你本人操作，请忽略这封邮件。`;
}

export function mailSubject(purpose: EmailTokenPurpose, locale: MailLocale): string {
  return SUBJECTS[locale][purpose];
}

export function buildMailLink(origin: string, purpose: EmailTokenPurpose, token: string): string {
  const path = purpose === 'VERIFY_EMAIL' ? '/verify-email' : '/reset-password';
  return `${origin}${path}?token=${encodeURIComponent(token)}`;
}

/** Picks en-US when the first Accept-Language tag is English, otherwise zh-CN. */
export function mailLocaleFromAcceptLanguage(header: string | undefined): MailLocale {
  if (!header) return 'zh-CN';
  const first = header.split(',')[0]?.trim().toLowerCase() ?? '';
  return first.startsWith('en') ? 'en-US' : 'zh-CN';
}

/**
 * Development / CI transport. Logs the purpose and a masked recipient only:
 * no link, no token, no full email, in any environment.
 */
export class LogMailTransport implements MailTransport {
  readonly name = 'log';
  private readonly logger = new Logger('MailTransport');
  private sentCount = 0;
  private readonly recorded: MailMessage[] = [];

  send(message: MailMessage): Promise<void> {
    this.sentCount += 1;
    // Tests read the link from here. Never in production, and never logged.
    if (process.env.NODE_ENV === 'test') this.recorded.push(message);
    this.logger.log(
      `mail not delivered (log transport): purpose=${message.purpose} to=${maskEmail(message.to)} locale=${message.locale}`,
    );
    return Promise.resolve();
  }

  count(): number {
    return this.sentCount;
  }

  /** Messages handed to this transport in this process. Test use only. */
  recordedMessages(): readonly MailMessage[] {
    return process.env.NODE_ENV === 'test' ? [...this.recorded] : [];
  }

  clearRecorded(): void {
    this.recorded.length = 0;
  }
}
