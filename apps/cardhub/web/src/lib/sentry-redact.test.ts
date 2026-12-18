import * as Sentry from '@sentry/react';
import { redactSentryBreadcrumb, redactSentryEvent, redactUrlTokens } from './sentry-redact';

const RESET_TOKEN = 'resetTok_ABC123-xyz';
const VERIFY_TOKEN = 'verifyTok_DEF456-uvw';

describe('Sentry URL token redaction', () => {
  it('replaces token values in query strings and hashes, leaving other params', () => {
    expect(redactUrlTokens('http://x/reset-password?token=' + RESET_TOKEN)).toBe(
      'http://x/reset-password?token=[Redacted]',
    );
    expect(redactUrlTokens('/verify-email?lang=en&token=' + VERIFY_TOKEN + '&a=1')).toBe(
      '/verify-email?lang=en&token=[Redacted]&a=1',
    );
    expect(redactUrlTokens('/reset-password#token=' + RESET_TOKEN)).toBe(
      '/reset-password#token=[Redacted]',
    );
    expect(redactUrlTokens('token=' + RESET_TOKEN)).toBe('token=[Redacted]');
    expect(redactUrlTokens('/cards?tokenish=1')).toBe('/cards?tokenish=1');
  });

  it('decodes encoded parameter names in the query and the hash before matching', () => {
    expect(redactUrlTokens('/reset-password?%74oken=' + RESET_TOKEN)).toBe(
      '/reset-password?%74oken=[Redacted]',
    );
    expect(redactUrlTokens('/verify-email?a=1&%74%6F%6B%65%6E=' + VERIFY_TOKEN)).toBe(
      '/verify-email?a=1&%74%6F%6B%65%6E=[Redacted]',
    );
    expect(redactUrlTokens('/reset-password#%74oken=' + RESET_TOKEN)).toBe(
      '/reset-password#%74oken=[Redacted]',
    );
    expect(redactUrlTokens('/reset-password#/x?tok%65n=' + RESET_TOKEN + '&b=2')).toBe(
      '/reset-password#/x?tok%65n=[Redacted]&b=2',
    );
    expect(redactUrlTokens('/reset-password?TOKEN=' + RESET_TOKEN)).toBe(
      '/reset-password?TOKEN=[Redacted]',
    );
    expect(redactUrlTokens('/cards?%74okenish=1')).toBe('/cards?%74okenish=1');
  });

  it('does not throw on a malformed % encoding and still redacts other token params', () => {
    expect(() => redactUrlTokens('/reset-password?%E0%A4%A=1&%zz=2')).not.toThrow();
    expect(redactUrlTokens('/reset-password?%E0%A4%A=1&token=' + RESET_TOKEN)).toBe(
      '/reset-password?%E0%A4%A=1&token=[Redacted]',
    );
    expect(redactUrlTokens('/verify-email?%&%74oken=' + VERIFY_TOKEN)).toBe(
      '/verify-email?%&%74oken=[Redacted]',
    );
  });

  it('redacts navigation, fetch and xhr breadcrumbs only', () => {
    const nav = redactSentryBreadcrumb({
      category: 'navigation',
      data: { from: '/reset-password?token=' + RESET_TOKEN, to: '/login' },
    });
    expect(nav.data.from).toBe('/reset-password?token=[Redacted]');
    const xhr = redactSentryBreadcrumb({
      category: 'xhr',
      data: { url: '/trpc/auth.verifyEmail?input=' + VERIFY_TOKEN },
    });
    expect(xhr.data.url).toBe('/trpc/auth.verifyEmail?input=' + VERIFY_TOKEN);
    const fetchCrumb = redactSentryBreadcrumb({
      category: 'fetch',
      data: { url: 'http://x/verify-email?token=' + VERIFY_TOKEN },
    });
    expect(fetchCrumb.data.url).toBe('http://x/verify-email?token=[Redacted]');
  });

  describe('real Sentry client envelopes', () => {
    const sent: string[] = [];

    beforeEach(() => {
      sent.length = 0;
      Sentry.init({
        dsn: 'https://public@o0.ingest.sentry.io/0',
        defaultIntegrations: false,
        integrations: [Sentry.browserApiErrorsIntegration(), Sentry.breadcrumbsIntegration()],
        transport: () => ({
          send: async (envelope) => {
            sent.push(JSON.stringify(envelope));
            return { statusCode: 200 };
          },
          flush: async () => true,
        }),
        beforeSend: (event) => redactSentryEvent(event),
        beforeBreadcrumb: (breadcrumb) => redactSentryBreadcrumb(breadcrumb),
      });
    });

    afterEach(async () => {
      await Sentry.close(1000);
      window.history.replaceState(null, '', '/');
    });

    it('/reset-password?token=…: an uncaught error envelope carries no raw token', async () => {
      window.history.replaceState(null, '', '/reset-password?token=' + RESET_TOKEN);
      Sentry.addBreadcrumb({
        category: 'navigation',
        data: { from: '/', to: '/reset-password?token=' + RESET_TOKEN },
      });
      Sentry.captureException(new Error('chunk load failed'));
      await Sentry.flush(2000);
      const all = sent.join('\n');
      expect(all).toContain('/reset-password?token=');
      expect(all).not.toContain(RESET_TOKEN);
      expect(all).toContain('[Redacted]');
    });

    it('/verify-email?token=…: an error before the verify request returns carries no raw token', async () => {
      window.history.replaceState(null, '', '/verify-email?token=' + VERIFY_TOKEN);
      Sentry.addBreadcrumb({
        category: 'fetch',
        data: { method: 'POST', url: window.location.href },
      });
      // Still in the checking state: the URL has not been cleaned by 2-7 yet.
      Sentry.captureException(new Error('render failed while checking'));
      await Sentry.flush(2000);
      const all = sent.join('\n');
      expect(all).toContain('/verify-email?token=');
      expect(all).not.toContain(VERIFY_TOKEN);
    });
  });
});
