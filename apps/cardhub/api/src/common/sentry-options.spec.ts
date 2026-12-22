import * as Sentry from '@sentry/node';
import { CREDENTIAL_HEADERS } from './credential-headers';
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
    expect(
      redactSensitiveParams('/a?openid=O&msg_signature=M&encrypt_type=aes&Msg_Signature=M2'),
    ).toBe('/a?openid=REDACTED&msg_signature=REDACTED&encrypt_type=aes&Msg_Signature=REDACTED');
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

  it('redacts S3 presigned URL signature and credential parameters (CH-208)', () => {
    const url =
      'https://minio.example/b/k?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AK%2F20261218&X-Amz-Signature=abc123&X-Amz-Security-Token=tok&keep=1';
    expect(redactSensitiveParams(url)).toBe(
      'https://minio.example/b/k?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=REDACTED&X-Amz-Signature=REDACTED&X-Amz-Security-Token=REDACTED&keep=1',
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

describe('callback request body in Sentry events (CH-257 AC257-5)', () => {
  const body = '{"ToUserName":"gh_test","Encrypt":"CIPHERTEXT_MARKER_257"}';
  const callbackVariants = [
    '/internal/wechat/media-check',
    '/internal/wechat/media-check/',
    '/internal/wechat/media-check//',
    '/INTERNAL/wechat/media-check',
    '/INTERNAL/wechat/Media-Check/',
  ];

  describe.each(callbackVariants)('callback path %s', (path) => {
    it('is dropped from error and transaction events', () => {
      const url = 'http://api.test' + path + '?msg_signature=abc';
      const error = scrubErrorEvent({ type: undefined, request: { url, data: body } });
      const transaction = scrubTransactionEvent({
        type: 'transaction' as const,
        request: { url, data: body },
      });
      for (const event of [error, transaction]) {
        expect(event.request).not.toHaveProperty('data');
        expect(JSON.stringify(event)).not.toContain('CIPHERTEXT_MARKER_257');
      }
    });
  });
});

describe('request credentials (backlog item 21 ⑤)', () => {
  const JWT = 'eyJhbGciOiJub25lIn0.PAYLOAD_LEAK.SIG_LEAK';
  const COOKIE = 'session=SESSION_LEAK; theme=THEME_LEAK';
  const CB = 'CALLBACK_TOKEN_LEAK';
  const request = () => ({
    url: 'http://api.test/trpc/forum.topics.bySlug',
    method: 'GET',
    headers: {
      authorization: `Bearer ${JWT}`,
      'proxy-authorization': 'Basic PROXY_LEAK',
      cookie: COOKIE,
      'x-callback-token': CB,
      'x-api-key': 'APIKEY_LEAK',
      'x-request-id': 'keep-request-id',
      'user-agent': 'keep-agent',
    },
    cookies: { session: 'SESSION_LEAK', theme: 'THEME_LEAK' },
  });
  const traceData = () => ({
    'http.method': 'GET',
    'http.request.header.authorization': '[Filtered]',
    'http.request.header.cookie.session': '[Filtered]',
    'http.request.header.cookie.theme': 'THEME_LEAK',
    'http.request.header.cookie': COOKIE,
    'http.request.header.x_callback_token': CB,
    'http.request.header.x_api_key': 'APIKEY_LEAK',
    'http.request.header.proxy_authorization': 'Basic PROXY_LEAK',
    'http.response.header.set_cookie': 'session=SETCOOKIE_LEAK',
    'http.request.header.x_request_id': 'keep-request-id',
    'http.request.header.user_agent': 'keep-agent',
  });
  const LEAKS = [
    'PAYLOAD_LEAK',
    'SESSION_LEAK',
    'THEME_LEAK',
    CB,
    'PROXY_LEAK',
    'APIKEY_LEAK',
    'SETCOOKIE_LEAK',
  ];
  const leaked = (event: unknown) => LEAKS.filter((leak) => JSON.stringify(event).includes(leak));

  it('redacts credential headers, drops cookies and credential span attributes of a transaction', () => {
    const event = {
      type: 'transaction' as const,
      request: request(),
      contexts: { trace: { trace_id: 'a'.repeat(32), span_id: 'b'.repeat(16), data: traceData() } },
      spans: [
        {
          span_id: 'c'.repeat(16),
          trace_id: 'a'.repeat(32),
          start_timestamp: 1,
          data: traceData(),
        },
      ],
    };
    const out = scrubTransactionEvent(event);
    expect(leaked(out)).toEqual([]);
    expect(out.request?.headers).toMatchObject({
      authorization: '[Redacted]',
      cookie: '[Redacted]',
      'x-callback-token': '[Redacted]',
      'x-request-id': 'keep-request-id',
      'user-agent': 'keep-agent',
    });
    expect(out.request).not.toHaveProperty('cookies');
    expect(out.request).toMatchObject({
      method: 'GET',
      url: 'http://api.test/trpc/forum.topics.bySlug',
    });
    for (const data of [out.contexts?.trace?.data, out.spans?.[0]?.data]) {
      expect(data).toMatchObject({
        'http.method': 'GET',
        'http.request.header.x_request_id': 'keep-request-id',
        'http.request.header.user_agent': 'keep-agent',
      });
      expect(
        Object.keys(data ?? {}).filter((key) => /authorization|cookie|callback|api_key/.test(key)),
      ).toEqual([]);
    }
  });

  it('does the same for an error event, whatever the case of the header name', () => {
    const event: Sentry.ErrorEvent = {
      type: undefined,
      request: {
        ...request(),
        headers: { ...request().headers, Authorization: `Bearer ${JWT}`, 'X-Callback-Token': CB },
      },
      contexts: { trace: { trace_id: 'a'.repeat(32), span_id: 'b'.repeat(16), data: traceData() } },
    };
    const out = scrubErrorEvent(event);
    expect(leaked(out)).toEqual([]);
    expect(out.request?.headers).toMatchObject({ 'x-request-id': 'keep-request-id' });
    expect(out.request).not.toHaveProperty('cookies');
  });

  it('leaves an event without a request alone', () => {
    const event = { type: 'transaction' as const, spans: [] };
    expect(scrubTransactionEvent(event)).toEqual(event);
  });

  it('redacts every header on the shared credential list, as a request header and as a span attribute', () => {
    const headers = Object.fromEntries(
      CREDENTIAL_HEADERS.map((name) => [name, `LIST_LEAK_${name}`] as const),
    );
    const attributes = Object.fromEntries(
      CREDENTIAL_HEADERS.map(
        (name) =>
          [`http.request.header.${name.replaceAll('-', '_')}`, `LIST_LEAK_${name}`] as const,
      ),
    );
    const out = scrubTransactionEvent({
      type: 'transaction' as const,
      request: { ...request(), headers: { ...headers, 'x-request-id': 'keep-request-id' } },
      contexts: {
        trace: {
          trace_id: 'a'.repeat(32),
          span_id: 'b'.repeat(16),
          data: { ...attributes, 'http.request.header.x_request_id': 'keep-request-id' },
        },
      },
    });
    expect(JSON.stringify(out)).not.toContain('LIST_LEAK_');
    expect(out.request?.headers).toMatchObject(
      Object.fromEntries(CREDENTIAL_HEADERS.map((name) => [name, '[Redacted]'] as const)),
    );
    expect(out.contexts?.trace?.data).toEqual({
      'http.request.header.x_request_id': 'keep-request-id',
    });
  });
});
