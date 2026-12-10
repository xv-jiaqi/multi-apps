import { createCipheriv, createDecipheriv } from 'node:crypto';
import { encryptMessage, fakeEncodingAesKey } from '../../../test/fixtures/wechat-secure-push';
import {
  decryptMessage,
  msgSignature,
  msgSignatureMatches,
  parseEncodingAesKey,
} from './wechat-crypto';

/**
 * Official security-mode example from the mini-program "消息推送" page
 * (https://developers.weixin.qq.com/miniprogram/dev/framework/server-ability/message-push.html,
 * page last edited 2026-12-01, fetched 2026-12-10). Token, EncodingAESKey and
 * AppID are the page's documented sample values, not credentials.
 */
const OFFICIAL = {
  token: 'AAAAA',
  encodingAesKey: 'A'.repeat(43),
  appId: 'wxba5fad812f8e6fb9',
  timestamp: '1714112445',
  nonce: '415670741',
  plainSignature: '6c5c811b55cc85e0e1b54100749188c20beb3f5d',
  msgSignature: '046e02f8204d34f8ba5fa3b1db94908f3df2e9b3',
  encrypt:
    '+qdx1OKCy+5JPCBFWw70tm0fJGb2Jmeia4FCB7kao+/Q5c/ohsOzQHi8khUOb05JCpj0JB4RvQMkUyus8TPxLKJGQqcvZqzDpVzazhZv6JsXUnnR8XGT740XgXZUXQ7vJVnAG+tE8NUd4yFyjPy7GgiaviNrlCTj+l5kdfMuFUPpRSrfMZuMcp3Fn2Pede2IuQrKEYwKSqFIZoNqJ4M8EajAsjLY2km32IIjdf8YL/P50F7mStwntrA2cPDrM1kb6mOcfBgRtWygb3VIYnSeOBrebufAlr7F9mFUPAJGj04=',
  message:
    '{"ToUserName":"gh_97417a04a28d","FromUserName":"o9AgO5Kd5ggOC-bXrbNODIiE3bGY","CreateTime":1714112445,"MsgType":"event","Event":"debug_demo","debug_str":"hello world"}',
  reply: {
    random: '707722b803182950',
    message: '{"demo_resp":"good luck"}',
    timestamp: '1713424427',
    encrypt:
      'ELGduP2YcVatjqIS+eZbp80MNLoAUWvzzyJxgGzxZO/5sAvd070Bs6qrLARC9nVHm48Y4hyRbtzve1L32tmxSQ==',
    msgSignature: '1b9339964ed2e271e7c7b6ff2b0ef902fc94dea1',
  },
};

function officialKey(): Buffer {
  const key = parseEncodingAesKey(OFFICIAL.encodingAesKey);
  if (!key) throw new Error('official key must parse');
  return key;
}

describe('wechat-crypto against the official security-mode example (AC257-1)', () => {
  it('derives a 32-byte AES key from the 43-character EncodingAESKey', () => {
    expect(officialKey()).toHaveLength(32);
  });

  it('computes the documented msg_signature over token, timestamp, nonce and Encrypt', () => {
    expect(
      msgSignature({
        token: OFFICIAL.token,
        timestamp: OFFICIAL.timestamp,
        nonce: OFFICIAL.nonce,
        encrypt: OFFICIAL.encrypt,
      }),
    ).toBe(OFFICIAL.msgSignature);
    // The plain signature in the same URL does not cover Encrypt: it must never match.
    expect(msgSignatureMatches(OFFICIAL.msgSignature, OFFICIAL.plainSignature)).toBe(false);
  });

  it('decrypts the documented Encrypt: 224 bytes, FullStr 205, msg_len 167, same message and appid', () => {
    const key = officialKey();
    const raw = Buffer.from(OFFICIAL.encrypt, 'base64');
    expect(raw).toHaveLength(224);
    const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
    decipher.setAutoPadding(false);
    const padded = Buffer.concat([decipher.update(raw), decipher.final()]);
    const full = padded.subarray(0, padded.length - (padded.at(-1) ?? 0));
    expect(full).toHaveLength(205);
    expect(full.subarray(0, 16).toString('latin1')).toBe('a8eedb185eb2fecf');
    expect(full.readUInt32BE(16)).toBe(167);

    const result = decryptMessage({
      aesKey: key,
      encrypt: OFFICIAL.encrypt,
      appId: OFFICIAL.appId,
    });
    expect(result).toEqual({ ok: true, message: OFFICIAL.message });
    expect(Buffer.byteLength(OFFICIAL.message)).toBe(167);
  });

  it('rebuilds the documented reply Encrypt byte for byte and its MsgSignature', () => {
    const encrypt = encryptMessage({
      encodingAesKey: OFFICIAL.encodingAesKey,
      message: OFFICIAL.reply.message,
      appId: OFFICIAL.appId,
      random: OFFICIAL.reply.random,
    });
    expect(encrypt).toBe(OFFICIAL.reply.encrypt);
    expect(Buffer.from(encrypt, 'base64')).toHaveLength(64);
    expect(
      msgSignature({
        token: OFFICIAL.token,
        timestamp: OFFICIAL.reply.timestamp,
        nonce: OFFICIAL.nonce,
        encrypt,
      }),
    ).toBe(OFFICIAL.reply.msgSignature);
  });

  it("would fail with Node's default 16-byte padding check: the pad byte is 19", () => {
    const key = officialKey();
    const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
    expect(() =>
      Buffer.concat([decipher.update(Buffer.from(OFFICIAL.encrypt, 'base64')), decipher.final()]),
    ).toThrow();
  });
});

describe('parseEncodingAesKey', () => {
  it.each([
    ['empty', ''],
    ['42 characters', 'A'.repeat(42)],
    ['44 characters', 'A'.repeat(44)],
    ['a non-base64 character', 'A'.repeat(42) + '-'],
    ['padding inside', 'A'.repeat(42) + '='],
  ])('rejects %s', (_label, value) => {
    expect(parseEncodingAesKey(value)).toBeNull();
  });

  it('accepts a generated 43-character key', () => {
    expect(parseEncodingAesKey(fakeEncodingAesKey())).toHaveLength(32);
  });
});

describe('decryptMessage failure paths (generated keys)', () => {
  const encodingAesKey = fakeEncodingAesKey();
  const key = parseEncodingAesKey(encodingAesKey);
  if (!key) throw new Error('generated key must parse');
  const appId = 'wx-fake-appid';

  function pad32(full: Buffer, padByte?: number): Buffer {
    const pad = 32 - (full.length % 32);
    return Buffer.concat([full, Buffer.alloc(pad, padByte ?? pad)]);
  }

  function encryptRaw(padded: Buffer): string {
    if (!key) throw new Error('generated key must parse');
    const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64');
  }

  function fullStr(message: string, length = Buffer.byteLength(message), tail = appId) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(length);
    return Buffer.concat([
      Buffer.from('0123456789abcdef'),
      len,
      Buffer.from(message),
      Buffer.from(tail),
    ]);
  }

  it('round-trips a generated message', () => {
    const encrypt = encryptMessage({ encodingAesKey, message: '{"a":1}', appId });
    expect(decryptMessage({ aesKey: key, encrypt, appId })).toEqual({
      ok: true,
      message: '{"a":1}',
    });
  });

  it('reports appid_mismatch for another appid', () => {
    const encrypt = encryptMessage({ encodingAesKey, message: '{}', appId: 'wx-other' });
    expect(decryptMessage({ aesKey: key, encrypt, appId })).toEqual({
      ok: false,
      reason: 'appid_mismatch',
    });
  });

  it.each([
    ['not base64', () => '***'],
    ['a length that is not a multiple of 32', () => Buffer.alloc(48).toString('base64')],
    ['empty after decoding', () => '='],
    [
      'a wrong key',
      () => encryptMessage({ encodingAesKey: fakeEncodingAesKey(), message: '{}', appId }),
    ],
    [
      'a flipped last byte',
      () => {
        const raw = Buffer.from(encryptMessage({ encodingAesKey, message: '{}', appId }), 'base64');
        raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 1;
        return raw.toString('base64');
      },
    ],
    ['pad byte 0', () => encryptRaw(Buffer.alloc(64, 0))],
    ['pad byte 33', () => encryptRaw(Buffer.concat([Buffer.alloc(31, 1), Buffer.alloc(33, 33)]))],
    [
      'uneven pad bytes',
      () => {
        const padded = pad32(fullStr('{}'));
        padded[padded.length - 2] = 1;
        return encryptRaw(padded);
      },
    ],
    ['msg_len past the end', () => encryptRaw(pad32(fullStr('{}', 10_000)))],
    ['too short for random and msg_len', () => encryptRaw(pad32(Buffer.from('short')))],
  ])('reports decrypt_failed for %s', (_label, make) => {
    expect(decryptMessage({ aesKey: key, encrypt: make(), appId })).toEqual({
      ok: false,
      reason: 'decrypt_failed',
    });
  });
});
