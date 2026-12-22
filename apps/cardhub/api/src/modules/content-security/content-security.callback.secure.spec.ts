import {
  authorizeSecure,
  looksSecure,
  parseSecureMessage,
  secureReplayKey,
} from './content-security.callback.controller';

/** The official security-mode example (see wechat-crypto.spec.ts for its source). */
const env = { callbackToken: 'AAAAA', encodingAesKey: 'A'.repeat(43), appId: 'wxba5fad812f8e6fb9' };
const NOW = 1714112445_000;
const ENCRYPT =
  '+qdx1OKCy+5JPCBFWw70tm0fJGb2Jmeia4FCB7kao+/Q5c/ohsOzQHi8khUOb05JCpj0JB4RvQMkUyus8TPxLKJGQqcvZqzDpVzazhZv6JsXUnnR8XGT740XgXZUXQ7vJVnAG+tE8NUd4yFyjPy7GgiaviNrlCTj+l5kdfMuFUPpRSrfMZuMcp3Fn2Pede2IuQrKEYwKSqFIZoNqJ4M8EajAsjLY2km32IIjdf8YL/P50F7mStwntrA2cPDrM1kb6mOcfBgRtWygb3VIYnSeOBrebufAlr7F9mFUPAJGj04=';
const query = {
  signature: '6c5c811b55cc85e0e1b54100749188c20beb3f5d',
  timestamp: '1714112445',
  nonce: '415670741',
  openid: 'o9AgO5Kd5ggOC-bXrbNODIiE3bGY',
  encrypt_type: 'aes',
  msg_signature: '046e02f8204d34f8ba5fa3b1db94908f3df2e9b3',
};
const body = { ToUserName: 'gh_97417a04a28d', Encrypt: ENCRYPT };

function run(overrides: Partial<Parameters<typeof authorizeSecure>[0]> = {}) {
  return authorizeSecure({ env, query, body, nowMs: NOW, headerToken: undefined, ...overrides });
}

describe('authorizeSecure on the official example', () => {
  it('verifies and decrypts the documented push, keyed by msg_signature under v2', () => {
    const result = run();
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error('expected ok');
    expect(JSON.parse(result.message)).toMatchObject({
      Event: 'debug_demo',
      debug_str: 'hello world',
    });
    expect(result.replayKey).toBe(secureReplayKey(query));
    expect(result.replayKey.startsWith('cardhub:wxcb:v2:')).toBe(true);
  });

  it('accepts an upper-case msg_signature', () => {
    expect(run({ query: { ...query, msg_signature: query.msg_signature.toUpperCase() } }).ok).toBe(
      true,
    );
  });

  it.each([
    ['token', { ...env, callbackToken: '' }],
    ['EncodingAESKey', { ...env, encodingAesKey: '' }],
    ['a 43-character EncodingAESKey', { ...env, encodingAesKey: 'A'.repeat(42) }],
    ['WECHAT_APP_ID', { ...env, appId: '' }],
  ])('is secure_not_configured without %s, before looking at the request', (_label, partial) => {
    expect(run({ env: partial, query: {}, body: {} })).toEqual({
      ok: false,
      reason: 'secure_not_configured',
    });
  });

  it('refuses the x-callback-token header even next to a valid push', () => {
    expect(run({ headerToken: 'AAAAA' })).toEqual({ ok: false, reason: 'secure_header_refused' });
    expect(run({ headerToken: '' })).toEqual({ ok: false, reason: 'secure_header_refused' });
  });

  it('checks the signature before the timestamp, and the timestamp before decrypting', () => {
    const late = NOW + 301_000;
    expect(run({ nowMs: late, query: { ...query, msg_signature: '0'.repeat(40) } })).toEqual({
      ok: false,
      reason: 'bad_msg_signature',
    });
    expect(run({ nowMs: late })).toEqual({ ok: false, reason: 'stale_timestamp' });
    expect(run({ nowMs: NOW + 300_000 }).ok).toBe(true);
  });

  it('does not accept the plain signature in place of msg_signature', () => {
    const { msg_signature: _dropped, ...plainOnly } = query;
    expect(run({ query: plainOnly })).toEqual({ ok: false, reason: 'missing_msg_signature' });
    expect(run({ query: { ...query, msg_signature: query.signature } })).toEqual({
      ok: false,
      reason: 'bad_msg_signature',
    });
  });

  it('reports appid_mismatch when another app id is configured', () => {
    expect(run({ env: { ...env, appId: 'wx0000000000000000' } })).toEqual({
      ok: false,
      reason: 'appid_mismatch',
    });
  });

  it.each([
    ['no body', undefined],
    ['an array body', [ENCRYPT]],
    ['a numeric Encrypt', { Encrypt: 1 }],
    ['an empty Encrypt', { Encrypt: '' }],
  ])('is missing_msg_signature for %s', (_label, badBody) => {
    expect(run({ body: badBody })).toEqual({ ok: false, reason: 'missing_msg_signature' });
  });
});

describe('looksSecure (plain-mode mode_mismatch)', () => {
  it.each([
    [{ msg_signature: 'x' }, {}, true],
    [{}, { Encrypt: 'x' }, true],
    [{ signature: 'x', timestamp: '1', nonce: '1', openid: 'o' }, { trace_id: 't' }, false],
    [{ encrypt_type: 'aes' }, {}, false],
  ])('query %j, body %j → %s', (q, b, expected) => {
    expect(looksSecure({ query: q, body: b })).toBe(expected);
  });
});

describe('parseSecureMessage', () => {
  it('returns the push for a valid message and null for anything else', () => {
    expect(parseSecureMessage('{"trace_id":"t","result":{"suggest":"pass"}}')).toMatchObject({
      trace_id: 't',
    });
    expect(parseSecureMessage('{"trace_id":"t",}')).toBeNull();
    expect(parseSecureMessage('{"note":"x"}')).toBeNull();
    expect(parseSecureMessage('')).toBeNull();
  });
});
