import * as Sentry from '@sentry/node';
import { isWechatApiUrl, scrubWechatBreadcrumb, sentryInitOptions } from './sentry-options';

const SECRET = 'APPSECRET_LEAK_254';
const TOKEN = 'ACCESS_TOKEN_LEAK_254';
const TOKEN_URL = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=wx1&secret=${SECRET}`;
const CHECK_URL = `https://api.weixin.qq.com/wxa/media_check_async?access_token=${TOKEN}`;

/** The breadcrumb the fetch integration records for an outgoing request. */
function fetchBreadcrumb(url: string): Sentry.Breadcrumb {
  const parsed = new URL(url);
  return {
    category: 'http',
    type: 'http',
    level: 'info',
    data: {
      url: parsed.origin + parsed.pathname,
      'http.method': 'POST',
      'http.query': parsed.search,
      status_code: 200,
    },
  };
}

describe('isWechatApiUrl', () => {
  it('matches only the WeChat API host', () => {
    expect(isWechatApiUrl(TOKEN_URL)).toBe(true);
    expect(isWechatApiUrl(CHECK_URL)).toBe(true);
    expect(isWechatApiUrl('https://api.weixin.qq.com.evil.test/x?secret=1')).toBe(false);
    expect(isWechatApiUrl('https://cdn.example/a.png')).toBe(false);
    expect(isWechatApiUrl('not a url')).toBe(false);
  });
});

describe('scrubWechatBreadcrumb', () => {
  it('keeps other breadcrumbs as they are', () => {
    const crumb = fetchBreadcrumb('https://cdn.example/a.png?size=2');
    expect(scrubWechatBreadcrumb(crumb)).toEqual(crumb);
  });
});

describe('Sentry events with the CH-254 options', () => {
  const envelopes: string[] = [];

  beforeAll(() => {
    Sentry.init({
      ...sentryInitOptions({
        SENTRY_DSN: 'https://public@o0.ingest.sentry.io/0',
        NODE_ENV: 'test',
      }),
      tracesSampleRate: 0,
      transport: (options) =>
        Sentry.createTransport(options, async (request) => {
          envelopes.push(
            typeof request.body === 'string'
              ? request.body
              : new TextDecoder().decode(request.body),
          );
          return { statusCode: 200 };
        }),
    });
  });

  afterAll(async () => {
    await Sentry.close(2_000);
  });

  it('sends no AppSecret and no access_token from WeChat fetch breadcrumbs', async () => {
    Sentry.addBreadcrumb(fetchBreadcrumb(TOKEN_URL));
    Sentry.addBreadcrumb(fetchBreadcrumb(CHECK_URL));
    Sentry.addBreadcrumb(fetchBreadcrumb('https://cdn.example/a.png?size=2'));
    Sentry.captureMessage('content security check failed');
    await Sentry.flush(2_000);

    const sent = envelopes.join('\n');
    expect(sent).toContain('content security check failed');
    expect(sent).toContain('https://api.weixin.qq.com/cgi-bin/token');
    expect(sent).toContain('?size=2');
    expect(sent).not.toContain(SECRET);
    expect(sent).not.toContain(TOKEN);
  });
});
