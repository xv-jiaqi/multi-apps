import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';

/**
 * WeChat message push, security mode (CH-257). Pure functions over
 * node:crypto, following the mini-program "消息推送" page:
 * - msg_signature = sha1 of token, timestamp, nonce and the body's Encrypt,
 *   sorted and joined (never the plain-mode signature);
 * - AESKey = Base64_Decode(EncodingAESKey + "="), 32 bytes;
 * - AES-256-CBC, IV = first 16 bytes of AESKey, PKCS#7 with block size 32;
 * - FullStr = random(16) + msg_len(4, big-endian) + msg + appid.
 * Nothing here logs; callers must not log the inputs or the plaintext.
 */

/** PKCS#7 block size WeChat uses (the key length), not AES's 16. */
const PKCS7_BLOCK = 32;
const RANDOM_BYTES = 16;
const LENGTH_BYTES = 4;
const ENCODING_AES_KEY = /^[A-Za-z0-9+/]{43}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The 32-byte AES key, or null when the EncodingAESKey is not 43 base64 characters. */
export function parseEncodingAesKey(encodingAesKey: string): Buffer | null {
  if (!ENCODING_AES_KEY.test(encodingAesKey)) return null;
  const key = Buffer.from(encodingAesKey + '=', 'base64');
  return key.length === 32 ? key : null;
}

export function msgSignature(args: {
  token: string;
  timestamp: string;
  nonce: string;
  encrypt: string;
}): string {
  return createHash('sha1')
    .update([args.token, args.timestamp, args.nonce, args.encrypt].sort().join(''))
    .digest('hex');
}

/** Constant-time comparison of a lowercase hex signature. */
export function msgSignatureMatches(expected: string, provided: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(provided.toLowerCase());
  return a.length === b.length && timingSafeEqual(a, b);
}

export type DecryptResult =
  | { ok: true; message: string }
  | { ok: false; reason: 'decrypt_failed' | 'appid_mismatch' };

function stripPkcs7(padded: Buffer): Buffer | null {
  const pad = padded[padded.length - 1];
  if (pad === undefined || pad < 1 || pad > PKCS7_BLOCK || pad > padded.length) return null;
  for (let i = padded.length - pad; i < padded.length; i += 1) {
    if (padded[i] !== pad) return null;
  }
  return padded.subarray(0, padded.length - pad);
}

/**
 * Decrypts one Encrypt field and checks that the trailing appid is appId.
 * Every malformed input is decrypt_failed; the reason never carries content.
 */
export function decryptMessage(args: {
  aesKey: Buffer;
  encrypt: string;
  appId: string;
}): DecryptResult {
  if (!BASE64.test(args.encrypt)) return { ok: false, reason: 'decrypt_failed' };
  const cipherText = Buffer.from(args.encrypt, 'base64');
  if (cipherText.length === 0 || cipherText.length % PKCS7_BLOCK !== 0) {
    return { ok: false, reason: 'decrypt_failed' };
  }
  let padded: Buffer;
  try {
    const decipher = createDecipheriv('aes-256-cbc', args.aesKey, args.aesKey.subarray(0, 16));
    // Node checks PKCS#7 against 16-byte blocks; WeChat pads to 32, so strip by hand.
    decipher.setAutoPadding(false);
    padded = Buffer.concat([decipher.update(cipherText), decipher.final()]);
  } catch {
    return { ok: false, reason: 'decrypt_failed' };
  }
  const full = stripPkcs7(padded);
  if (!full || full.length < RANDOM_BYTES + LENGTH_BYTES) {
    return { ok: false, reason: 'decrypt_failed' };
  }
  const messageLength = full.readUInt32BE(RANDOM_BYTES);
  const messageStart = RANDOM_BYTES + LENGTH_BYTES;
  if (messageLength > full.length - messageStart) return { ok: false, reason: 'decrypt_failed' };
  const message = full.subarray(messageStart, messageStart + messageLength);
  const appId = full.subarray(messageStart + messageLength);
  const expected = Buffer.from(args.appId);
  if (appId.length !== expected.length || !timingSafeEqual(appId, expected)) {
    return { ok: false, reason: 'appid_mismatch' };
  }
  return { ok: true, message: message.toString('utf8') };
}
