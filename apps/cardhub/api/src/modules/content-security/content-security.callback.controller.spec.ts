import { createHash } from 'node:crypto';
import { authorizeCallback, wechatSignature } from './content-security.callback.controller';

const TOKEN = 'AAAAA';

function signed(timestamp = '1714036504', nonce = '1514711492') {
  return { signature: wechatSignature({ token: TOKEN, timestamp, nonce }), timestamp, nonce };
}

const devEnv = { callbackToken: TOKEN, nodeEnv: 'development', envName: '' };
const stagingEnv = { callbackToken: TOKEN, nodeEnv: 'production', envName: 'staging' };
const prodEnv = { callbackToken: TOKEN, nodeEnv: 'production', envName: 'prod' };

describe('wechatSignature', () => {
  it('matches the example in the WeChat message-push docs', () => {
    expect(wechatSignature({ token: TOKEN, timestamp: '1714036504', nonce: '1514711492' })).toBe(
      'f464b24fc39322e44b38aa78f5edd27bd1441696',
    );
  });

  it('is sha1 over the sorted token, timestamp and nonce', () => {
    const expected = createHash('sha1').update(['1', '2', 'tok'].sort().join('')).digest('hex');
    expect(wechatSignature({ token: 'tok', timestamp: '2', nonce: '1' })).toBe(expected);
  });
});

describe('authorizeCallback', () => {
  it('accepts a correct WeChat signature in every environment', () => {
    for (const env of [devEnv, stagingEnv, prodEnv]) {
      expect(authorizeCallback({ env, query: signed(), headerToken: undefined })).toEqual({
        ok: true,
        via: 'signature',
      });
    }
  });

  it('rejects a wrong signature', () => {
    expect(
      authorizeCallback({
        env: prodEnv,
        query: { ...signed(), signature: 'f464b24fc39322e44b38aa78f5edd27bd1441697' },
        headerToken: undefined,
      }),
    ).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('rejects a signature made for another nonce', () => {
    const query = { ...signed(), nonce: '999' };
    expect(authorizeCallback({ env: prodEnv, query, headerToken: undefined })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('rejects a request with no signature and no header', () => {
    expect(authorizeCallback({ env: prodEnv, query: {}, headerToken: undefined })).toEqual({
      ok: false,
      reason: 'missing_signature',
    });
  });

  it('rejects everything while the token is not configured', () => {
    const env = { ...devEnv, callbackToken: '' };
    expect(
      authorizeCallback({
        env,
        query: {
          signature: wechatSignature({ token: '', timestamp: '1', nonce: '2' }),
          timestamp: '1',
          nonce: '2',
        },
        headerToken: '',
      }),
    ).toEqual({ ok: false, reason: 'token_unset' });
  });

  it('accepts the x-callback-token header only on dev and staging', () => {
    expect(authorizeCallback({ env: devEnv, query: {}, headerToken: TOKEN })).toEqual({
      ok: true,
      via: 'header',
    });
    expect(authorizeCallback({ env: stagingEnv, query: {}, headerToken: TOKEN })).toEqual({
      ok: true,
      via: 'header',
    });
    expect(authorizeCallback({ env: prodEnv, query: {}, headerToken: TOKEN })).toEqual({
      ok: false,
      reason: 'header_not_allowed',
    });
    expect(
      authorizeCallback({ env: { ...prodEnv, envName: '' }, query: {}, headerToken: TOKEN }),
    ).toEqual({ ok: false, reason: 'header_not_allowed' });
  });

  it('rejects a wrong header token', () => {
    expect(authorizeCallback({ env: devEnv, query: {}, headerToken: 'nope' })).toEqual({
      ok: false,
      reason: 'bad_header_token',
    });
  });

  it('treats repeated query parameters as a bad signature, not a crash', () => {
    const query = { ...signed(), nonce: ['1514711492', '1'] };
    expect(authorizeCallback({ env: prodEnv, query, headerToken: undefined })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });
});
