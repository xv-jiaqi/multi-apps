import { WechatApiSecCheckClient } from './wechat-sec-check.client';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function tokenResponse(token = 'tok'): Response {
  return jsonResponse({ access_token: token, expires_in: 7200 });
}

function clientWith(fetchImpl: typeof fetch) {
  return new WechatApiSecCheckClient({ appId: 'wx-app', appSecret: 'wx-secret', fetchImpl });
}

describe('WechatApiSecCheckClient', () => {
  it('sends msgSecCheck v2 and returns suggest', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('/cgi-bin/token')) return tokenResponse();
      return jsonResponse({ errcode: 0, result: { suggest: 'review', label: 200 } });
    };
    await expect(
      clientWith(fetchImpl).msgSecCheck({ openid: 'o1', scene: 3, content: 'hello' }),
    ).resolves.toEqual({ ok: true, suggest: 'review' });
    const check = calls.find((call) => call.url.includes('msg_sec_check'));
    expect(check?.url).toContain('access_token=tok');
    expect(JSON.parse(String(check?.init?.body))).toEqual({
      openid: 'o1',
      scene: 3,
      version: 2,
      content: 'hello',
    });
    expect(String(check?.url)).not.toContain('wx-secret');
    expect(String(check?.init?.body)).not.toContain('wx-secret');
  });

  it('returns a mediaCheckAsync trace id', async () => {
    const fetchImpl: typeof fetch = async (url) => {
      if (String(url).includes('/cgi-bin/token')) return tokenResponse();
      return jsonResponse({ errcode: 0, trace_id: 'tr-1' });
    };
    await expect(
      clientWith(fetchImpl).mediaCheckAsync({
        openid: 'o1',
        scene: 4,
        mediaUrl: 'https://cdn.example/a.png',
        mediaType: 2,
      }),
    ).resolves.toEqual({ ok: true, traceId: 'tr-1' });
  });

  it.each([
    {
      label: 'a non-zero errcode',
      check: () => jsonResponse({ errcode: 87014, errmsg: 'risky content' }),
      expected: { ok: false, reason: 'errcode', errcode: 87014 },
    },
    {
      label: 'an HTTP 5xx',
      check: () => jsonResponse({ errcode: -1 }, 502),
      expected: { ok: false, reason: 'http', errcode: null },
    },
    {
      label: 'a payload without result',
      check: () => jsonResponse({ errcode: 0 }),
      expected: { ok: false, reason: 'malformed', errcode: null },
    },
    {
      label: 'a body that is not JSON',
      check: () => new Response('<html>busy</html>', { status: 200 }),
      expected: { ok: false, reason: 'malformed', errcode: null },
    },
  ])('classifies $label as a failed msgSecCheck', async ({ check, expected }) => {
    const fetchImpl: typeof fetch = async (url) =>
      String(url).includes('/cgi-bin/token') ? tokenResponse() : check();
    await expect(
      clientWith(fetchImpl).msgSecCheck({ openid: 'o1', scene: 2, content: 'x' }),
    ).resolves.toEqual(expected);
  });

  it('classifies an aborted msgSecCheck as a timeout', async () => {
    const controller = new AbortController();
    const fetchImpl: typeof fetch = async (url, init) => {
      if (String(url).includes('/cgi-bin/token')) return tokenResponse();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
        controller.abort();
      });
    };
    await expect(
      clientWith(fetchImpl).msgSecCheck({
        openid: 'o1',
        scene: 2,
        content: 'x',
        signal: controller.signal,
      }),
    ).resolves.toEqual({ ok: false, reason: 'timeout', errcode: null });
  });

  it.each([40001, 42001])(
    'drops the cached token and retries once after errcode %i',
    async (errcode) => {
      const tokens: string[] = [];
      let tokenHits = 0;
      const fetchImpl: typeof fetch = async (url) => {
        const href = String(url);
        if (href.includes('/cgi-bin/token')) {
          tokenHits += 1;
          return tokenResponse(`tok-${tokenHits}`);
        }
        tokens.push(new URL(href).searchParams.get('access_token') ?? '');
        return tokens.length === 1
          ? jsonResponse({ errcode, errmsg: 'access_token expired' })
          : jsonResponse({ errcode: 0, result: { suggest: 'pass' } });
      };
      await expect(
        clientWith(fetchImpl).msgSecCheck({ openid: 'o1', scene: 3, content: 'x' }),
      ).resolves.toEqual({ ok: true, suggest: 'pass' });
      expect(tokens).toEqual(['tok-1', 'tok-2']);
    },
  );

  it('fails after the one token retry when WeChat still rejects the token', async () => {
    let checks = 0;
    const fetchImpl: typeof fetch = async (url) => {
      if (String(url).includes('/cgi-bin/token')) return tokenResponse();
      checks += 1;
      return jsonResponse({ errcode: 42001, errmsg: 'access_token expired' });
    };
    await expect(
      clientWith(fetchImpl).msgSecCheck({ openid: 'o1', scene: 3, content: 'x' }),
    ).resolves.toEqual({ ok: false, reason: 'errcode', errcode: 42001 });
    expect(checks).toBe(2);
  });

  it('reports a failed token request as a failed check', async () => {
    const fetchImpl: typeof fetch = async () => jsonResponse({ errcode: -1 }, 503);
    await expect(
      clientWith(fetchImpl).msgSecCheck({ openid: 'o1', scene: 3, content: 'x' }),
    ).resolves.toEqual({ ok: false, reason: 'http', errcode: null });
  });

  it('classifies a failed mediaCheckAsync submit', async () => {
    const fetchImpl: typeof fetch = async (url) =>
      String(url).includes('/cgi-bin/token')
        ? tokenResponse()
        : jsonResponse({ errcode: 45009, errmsg: 'quota' });
    await expect(
      clientWith(fetchImpl).mediaCheckAsync({
        openid: 'o1',
        scene: 3,
        mediaUrl: 'https://cdn.example/a.png',
        mediaType: 2,
      }),
    ).resolves.toEqual({ ok: false, reason: 'errcode', errcode: 45009 });
  });

  it('exchanges a login code for openid and drops session_key', async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (url) => {
      calls.push(String(url));
      return jsonResponse({
        openid: 'o-user-1',
        session_key: 'should-not-escape',
        unionid: 'u-1',
        errcode: 0,
      });
    };
    const client = new WechatApiSecCheckClient({
      appId: 'wx-app',
      appSecret: 'wx-secret',
      fetchImpl,
    });
    const result = await client.code2Session({ code: 'js-code-1' });
    expect(result).toEqual({ ok: true, openid: 'o-user-1' });
    expect(JSON.stringify(result)).not.toContain('should-not-escape');
    expect(JSON.stringify(result)).not.toContain('session_key');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('https://api.weixin.qq.com/sns/jscode2session');
    expect(calls[0]).toContain('appid=wx-app');
    expect(calls[0]).toContain('js_code=js-code-1');
    expect(calls[0]).toContain('grant_type=authorization_code');
  });

  it('returns a failed result when WeChat rejects the code, without leaking errmsg', async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({ errcode: 40163, errmsg: 'code been used, session_key leaked?' });
    const client = new WechatApiSecCheckClient({
      appId: 'wx-app',
      appSecret: 'wx-secret',
      fetchImpl,
    });
    const result = await client.code2Session({ code: 'used-code' });
    expect(result).toEqual({ ok: false, errcode: 40163, reason: 'invalid' });
    expect(JSON.stringify(result)).not.toMatch(/session_key|leaked|errmsg/i);
  });

  it('returns a failed result when the HTTP call fails, without retrying', async () => {
    let hits = 0;
    const fetchImpl: typeof fetch = async () => {
      hits += 1;
      return jsonResponse({ errcode: -1, errmsg: 'system error' }, 500);
    };
    const client = new WechatApiSecCheckClient({
      appId: 'wx-app',
      appSecret: 'wx-secret',
      fetchImpl,
    });
    await expect(client.code2Session({ code: 'js-code-2' })).resolves.toEqual({
      ok: false,
      errcode: null,
      reason: 'http',
    });
    expect(hits).toBe(1);
  });

  it('returns a timeout failure without retrying or leaking secrets', async () => {
    let hits = 0;
    const fetchImpl: typeof fetch = async () => {
      hits += 1;
      const error = new Error('The operation was aborted due to timeout');
      error.name = 'TimeoutError';
      throw error;
    };
    const client = new WechatApiSecCheckClient({
      appId: 'wx-app',
      appSecret: 'wx-secret',
      fetchImpl,
    });
    const result = await client.code2Session({ code: 'js-code-3' });
    expect(result).toEqual({ ok: false, errcode: null, reason: 'timeout' });
    expect(hits).toBe(1);
    expect(JSON.stringify(result)).not.toMatch(/session_key|wx-secret|js-code-3/i);
  });
});
