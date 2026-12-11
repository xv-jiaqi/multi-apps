import * as Sentry from '@sentry/node';
import {
  isWechatApiUrl,
  redactDeep,
  redactSensitiveParams,
  scrubErrorEvent,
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

describe('request bodies (backlog item 21)', () => {
  const request = {
    method: 'POST',
    url: 'http://api.test/trpc/auth.login',
    headers: { 'user-agent': 'probe/1' },
    data: '{"identifier":"u","password":"PASSWORD_LEAK_21"}',
  };

  it.each(['/trpc/auth.login', '/internal/wechat/media-check/', '/INTERNAL/wechat/media-check'])(
    'drops request.data of a transaction on %s and keeps the rest of the request',
    (path) => {
      const event = {
        type: 'transaction' as const,
        request: { ...request, url: `http://api.test${path}` },
      };
      const sent = scrubTransactionEvent(event);
      expect(JSON.stringify(sent)).not.toContain('PASSWORD_LEAK_21');
      expect(sent.request).toEqual({
        method: 'POST',
        url: `http://api.test${path}`,
        headers: { 'user-agent': 'probe/1' },
      });
    },
  );

  it('drops request.data of an error event too', () => {
    const sent = scrubErrorEvent({ type: undefined, request });
    expect(JSON.stringify(sent)).not.toContain('PASSWORD_LEAK_21');
    expect(sent.request).toEqual({
      method: 'POST',
      url: request.url,
      headers: { 'user-agent': 'probe/1' },
    });
  });
});

describe('scrubTransactionEvent attribute names', () => {
  it('strips the query of every http.* and url.* attribute, including names no list knows', () => {
    const data = {
      'http.target': '/internal/wechat/media-check?signature=S1&nonce=N1',
      'http.future_field': '/x?input=I1',
      'url.path_and_query': '/y?echostr=E1',
      'http.query': 'signature=S2',
      'url.query': '?nonce=N2',
      'http.route': '/trpc/:path',
      note: 'not a url attribute?keep=1',
    };
    const event = {
      type: 'transaction' as const,
      contexts: { trace: { trace_id: 'a'.repeat(32), span_id: 'b'.repeat(16), data } },
      spans: [],
    };
    const sent = JSON.stringify(scrubTransactionEvent(event));
    expect(sent).not.toMatch(/[SNIE][12]/);
    expect(sent).toContain('/internal/wechat/media-check');
    expect(sent).toContain('/trpc/:path');
    expect(sent).toContain('?keep=1');
  });
});

describe('redactSensitiveParams and redactDeep', () => {
  it('redacts the values of sensitive parameters wherever they appear in a string', () => {
    expect(redactSensitiveParams('/a?signature=S&timestamp=1&nonce=N&echostr=E&keep=1')).toBe(
      '/a?signature=REDACTED&timestamp=REDACTED&nonce=REDACTED&echostr=REDACTED&keep=1',
    );
    expect(redactSensitiveParams('nonce=N&x=1')).toBe('nonce=REDACTED&x=1');
    expect(redactSensitiveParams('GET /t?batch=1&INPUT=%7B%7D')).toBe(
      'GET /t?batch=1&INPUT=REDACTED',
    );
    expect(redactSensitiveParams('/x%3Fsecret%3DSEC%26a%3D1')).toBe(
      '/x%3Fsecret%3DREDACTED%26a%3D1',
    );
    expect(redactSensitiveParams('/b?access_token=T;other=1')).toBe(
      '/b?access_token=REDACTED;other=1',
    );
  });

  it('leaves text that merely mentions a name alone', () => {
    const text = 'the nonce was reused; timestamp=ok? size=2 /a?tokens=1&nonces=2';
    expect(redactSensitiveParams(text)).toBe(text);
  });

  it('rewrites strings at any depth, in arrays and objects, and survives cycles', () => {
    const inner: Record<string, unknown> = { deep: ['x', { u: '/p?nonce=N' }] };
    inner.self = inner;
    const root = { a: { b: [{ c: 'echostr=E' }] }, inner, n: 5, ok: '/a?size=2' };
    redactDeep(root);
    const text = JSON.stringify({ ...root, inner: { deep: inner.deep } });
    expect(text).not.toMatch(/"N"|=E"|=N"/);
    expect(text).toContain('echostr=REDACTED');
    expect(text).toContain('nonce=REDACTED');
    expect(text).toContain('/a?size=2');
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
