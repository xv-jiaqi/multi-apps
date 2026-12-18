import {
  readMailTransportConfig,
  maskEmail,
  buildMailLink,
  LogMailTransport,
  mailLocaleFromAcceptLanguage,
} from './mail-transport';
import { createEmailToken, emailTokenHashEquals, hashEmailToken } from './email-token';

describe('CH-310 mail transport config (AC310-5)', () => {
  it('delivers with the default log transport outside production', () => {
    expect(readMailTransportConfig({ NODE_ENV: 'development' }).delivers).toBe(true);
    expect(readMailTransportConfig({ NODE_ENV: 'test', MAIL_TRANSPORT: 'log' }).delivers).toBe(
      true,
    );
  });

  it('does not deliver in production with MAIL_TRANSPORT=log, without blocking startup', () => {
    expect(readMailTransportConfig({ NODE_ENV: 'production' })).toMatchObject({
      kind: 'log',
      delivers: false,
    });
    expect(
      readMailTransportConfig({ NODE_ENV: 'production', MAIL_TRANSPORT: 'log' }).delivers,
    ).toBe(false);
    expect(
      readMailTransportConfig({ NODE_ENV: 'production', MAIL_TRANSPORT: 'other' }).delivers,
    ).toBe(false);
  });
});

describe('CH-310 log transport', () => {
  it('masks the recipient and never logs the link or token', async () => {
    const transport = new LogMailTransport();
    const lines: string[] = [];
    const spy = jest.spyOn(transport['logger'], 'log').mockImplementation((message: unknown) => {
      lines.push(String(message));
    });
    const token = createEmailToken();
    await transport.send({
      to: 'alice@example.com',
      purpose: 'RESET_PASSWORD',
      link: buildMailLink('https://web.example', 'RESET_PASSWORD', token),
      expiresAt: new Date(),
      locale: 'zh-CN',
    });
    spy.mockRestore();
    expect(transport.count()).toBe(1);
    const text = lines.join('\n');
    expect(text).not.toContain(token);
    expect(text).not.toContain('alice@example.com');
    expect(text).toContain('a***@example.com');
    expect(maskEmail('alice@example.com')).toBe('a***@example.com');
  });

  it('builds the spec links and picks the locale from Accept-Language', () => {
    expect(buildMailLink('https://w', 'VERIFY_EMAIL', 'a b')).toBe(
      'https://w/verify-email?token=a%20b',
    );
    expect(buildMailLink('https://w', 'RESET_PASSWORD', 'x')).toBe(
      'https://w/reset-password?token=x',
    );
    expect(mailLocaleFromAcceptLanguage('en-GB,en;q=0.9')).toBe('en-US');
    expect(mailLocaleFromAcceptLanguage('zh-CN')).toBe('zh-CN');
    expect(mailLocaleFromAcceptLanguage(undefined)).toBe('zh-CN');
  });
});

describe('CH-310 email tokens', () => {
  it('creates 32-byte base64url tokens and stores sha256 hex', () => {
    const token = createEmailToken();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(hashEmailToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashEmailToken(token)).not.toBe(token);
  });

  it('compares hashes and rejects malformed stored values', () => {
    const hash = hashEmailToken('abc');
    expect(emailTokenHashEquals(hash, hashEmailToken('abc'))).toBe(true);
    expect(emailTokenHashEquals(hash, hashEmailToken('abd'))).toBe(false);
    expect(emailTokenHashEquals('', '')).toBe(false);
    expect(emailTokenHashEquals('zz', hash)).toBe(false);
  });
});
