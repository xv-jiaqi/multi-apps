import * as Sentry from '@sentry/node';
import {
  isWechatApiUrl,
  scrubTransactionEvent,
  scrubWechatBreadcrumb,
  sentryInitOptions,
} from './sentry-options';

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

describe('scrubTransactionEvent', () => {
  it('drops the query from the request, the root span and child spans', () => {
    const event = {
      type: 'transaction' as const,
      request: {
        url: 'http://api.test/internal/wechat/media-check?nonce=N1',
        query_string: 'nonce=N1',
      },
      contexts: {
        trace: {
          trace_id: 'a'.repeat(32),
          span_id: 'b'.repeat(16),
          data: { 'url.full': 'http://api.test/x?nonce=N2', 'url.query': '?nonce=N2', keep: 1 },
        },
      },
      spans: [
        {
          span_id: 'c'.repeat(16),
          trace_id: 'a'.repeat(32),
          start_timestamp: 1,
          data: { 'http.query': '?nonce=N3', 'http.url': 'http://api.test/y?nonce=N3' },
        },
      ],
    };
    const sent = JSON.stringify(scrubTransactionEvent(event));
    expect(sent).not.toMatch(/N[123]/);
    expect(sent).toContain('http://api.test/x');
    expect(sent).toContain('"keep":1');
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
