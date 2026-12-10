import { createCipheriv, randomBytes } from 'node:crypto';
import { msgSignature } from '../../src/modules/content-security/wechat-crypto';

/**
 * Test-only encryption for WeChat security-mode pushes (CH-257). Production
 * code never encrypts: a media-check push only needs 200 or "success".
 */
export function encryptMessage(args: {
  encodingAesKey: string;
  message: string;
  appId: string;
  /** 16 characters; random by default. */
  random?: string;
}): string {
  const key = Buffer.from(args.encodingAesKey + '=', 'base64');
  const message = Buffer.from(args.message, 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(message.length);
  const random = args.random
    ? Buffer.from(args.random, 'latin1')
    : Buffer.from(randomBytes(8).toString('hex'), 'latin1');
  const full = Buffer.concat([random, length, message, Buffer.from(args.appId, 'latin1')]);
  const pad = 32 - (full.length % 32);
  const padded = Buffer.concat([full, Buffer.alloc(pad, pad)]);
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64');
}

/** A fresh 43-character EncodingAESKey; never a real one. */
export function fakeEncodingAesKey(): string {
  return randomBytes(32).toString('base64').slice(0, 43);
}

/** Query and body exactly as WeChat sends a security-mode push. */
export function securePush(args: {
  token: string;
  encodingAesKey: string;
  appId: string;
  message: string;
  skewSeconds?: number;
  nonce?: string;
}) {
  const timestamp = String(Math.floor(Date.now() / 1000) + (args.skewSeconds ?? 0));
  const nonce = args.nonce ?? String(Math.floor(Math.random() * 1e9));
  const encrypt = encryptMessage({
    encodingAesKey: args.encodingAesKey,
    message: args.message,
    appId: args.appId,
  });
  return {
    query: {
      signature: '0'.repeat(40),
      timestamp,
      nonce,
      openid: 'o-test-openid',
      encrypt_type: 'aes',
      msg_signature: msgSignature({ token: args.token, timestamp, nonce, encrypt }),
    },
    body: { ToUserName: 'gh_test', Encrypt: encrypt },
    encrypt,
  };
}
