import { contentSecurityEnvError, readContentSecurityEnv } from './content-security-env';
import { validateEnv } from './env.validation';

describe('readContentSecurityEnv', () => {
  it('treats empty credentials and empty test switch as unconfigured', () => {
    const env = readContentSecurityEnv({
      NODE_ENV: 'development',
      WECHAT_APP_ID: '  ',
      WECHAT_APP_SECRET: '',
      CONTENT_SECURITY_TEST_RESULT: '  ',
    });
    expect(env.credentialsConfigured).toBe(false);
    expect(env.testResult).toBeNull();
    expect(contentSecurityEnvError(env)).toBeUndefined();
  });

  it('parses a test switch in non-production', () => {
    const env = readContentSecurityEnv({
      NODE_ENV: 'test',
      CONTENT_SECURITY_TEST_RESULT: 'RISKY',
    });
    expect(env.testResult).toBe('risky');
    expect(contentSecurityEnvError(env)).toBeUndefined();
  });

  it('rejects an unknown test-switch value', () => {
    expect(() => readContentSecurityEnv({ CONTENT_SECURITY_TEST_RESULT: 'block' })).toThrow(
      'CONTENT_SECURITY_TEST_RESULT must be empty or one of: pass, review, risky, ' +
        'text_timeout, text_errcode, media_submit_failed',
    );
  });

  it.each([
    { value: 'text_timeout', testResult: null, testFault: 'text_timeout' },
    { value: 'TEXT_ERRCODE', testResult: null, testFault: 'text_errcode' },
    { value: 'media_submit_failed', testResult: 'pass', testFault: 'media_submit_failed' },
    { value: 'review', testResult: 'review', testFault: null },
  ])('reads $value as testResult $testResult and testFault $testFault', (row) => {
    const env = readContentSecurityEnv({
      NODE_ENV: 'test',
      CONTENT_SECURITY_TEST_RESULT: row.value,
    });
    expect(env.testResult).toBe(row.testResult);
    expect(env.testFault).toBe(row.testFault);
  });

  it('fails closed for an injected fault in production outside staging', () => {
    const prod = readContentSecurityEnv({
      NODE_ENV: 'production',
      ENV_NAME: 'prod',
      CONTENT_SECURITY_TEST_RESULT: 'text_timeout',
    });
    expect(contentSecurityEnvError(prod)).toBe(
      'CONTENT_SECURITY_TEST_RESULT must not be set when NODE_ENV=production',
    );
    const staging = readContentSecurityEnv({
      NODE_ENV: 'production',
      ENV_NAME: 'staging',
      CONTENT_SECURITY_TEST_RESULT: 'text_timeout',
    });
    expect(contentSecurityEnvError(staging)).toBeUndefined();
  });

  it('flags a test switch in production so startup can fail closed', () => {
    const env = readContentSecurityEnv({
      NODE_ENV: 'production',
      CONTENT_SECURITY_TEST_RESULT: 'pass',
      WECHAT_APP_ID: 'wx-app',
      WECHAT_APP_SECRET: 'wx-secret',
    });
    expect(env.credentialsConfigured).toBe(true);
    expect(contentSecurityEnvError(env)).toBe(
      'CONTENT_SECURITY_TEST_RESULT must not be set when NODE_ENV=production',
    );
  });
});

describe('callback mode and EncodingAESKey (CH-257)', () => {
  const FAKE_KEY = 'A'.repeat(43);

  it('defaults to plain when the mode is unset, empty or blank', () => {
    for (const value of [undefined, null, '', '   ']) {
      const env = readContentSecurityEnv({ WECHAT_MEDIA_CHECK_CALLBACK_MODE: value });
      expect(env.callbackMode).toBe('plain');
    }
    expect(readContentSecurityEnv({}).callbackMode).toBe('plain');
  });

  it.each([
    { value: 'plain', mode: 'plain' },
    { value: 'secure', mode: 'secure' },
    { value: ' Secure ', mode: 'secure' },
    { value: 'PLAIN', mode: 'plain' },
  ])('reads %j as %s', (row) => {
    expect(
      readContentSecurityEnv({ WECHAT_MEDIA_CHECK_CALLBACK_MODE: row.value }).callbackMode,
    ).toBe(row.mode);
  });

  it.each(['compat', 'both', 'aes', 'xml', 'true', '1', 'secure,plain'])(
    'rejects the unknown mode %j without echoing it',
    (value) => {
      const read = () => readContentSecurityEnv({ WECHAT_MEDIA_CHECK_CALLBACK_MODE: value });
      expect(read).toThrow('WECHAT_MEDIA_CHECK_CALLBACK_MODE must be empty, plain or secure');
      expect(read).not.toThrow(new RegExp(`${value}\b`));
    },
  );

  it('fails startup validation on an unknown mode, in production and outside it', () => {
    for (const nodeEnv of ['production', 'development']) {
      expect(() =>
        validateEnv({
          NODE_ENV: nodeEnv,
          JWT_SECRET: 'j'.repeat(40),
          DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
          PUBLIC_WEB_ORIGIN: 'https://cardhub.example',
          WECHAT_MEDIA_CHECK_CALLBACK_MODE: 'compat',
        }),
      ).toThrow('WECHAT_MEDIA_CHECK_CALLBACK_MODE must be empty, plain or secure');
    }
  });

  it('reads the EncodingAESKey trimmed, and empty when unset', () => {
    expect(readContentSecurityEnv({}).encodingAesKey).toBe('');
    expect(
      readContentSecurityEnv({ WECHAT_MEDIA_CHECK_ENCODING_AES_KEY: ` ${FAKE_KEY} ` })
        .encodingAesKey,
    ).toBe(FAKE_KEY);
  });

  it('fails startup on a set but malformed EncodingAESKey in secure mode, without echoing it (CH-257 B)', () => {
    const error = 'WECHAT_MEDIA_CHECK_ENCODING_AES_KEY must be 43 base64 characters (32 bytes)';
    for (const key of ['A'.repeat(42), 'A'.repeat(44), 'A'.repeat(42) + '-']) {
      const message = contentSecurityEnvError(
        readContentSecurityEnv({
          WECHAT_MEDIA_CHECK_CALLBACK_MODE: 'secure',
          WECHAT_MEDIA_CHECK_ENCODING_AES_KEY: key,
        }),
      );
      expect(message).toBe(error);
      expect(message).not.toContain(key);
    }
    expect(() =>
      validateEnv({
        NODE_ENV: 'development',
        WECHAT_MEDIA_CHECK_CALLBACK_MODE: 'secure',
        WECHAT_MEDIA_CHECK_ENCODING_AES_KEY: 'short',
      }),
    ).toThrow(error);
  });

  it('never fails startup for a missing key, or for any key in plain mode', () => {
    for (const source of [
      {},
      { WECHAT_MEDIA_CHECK_CALLBACK_MODE: 'plain', WECHAT_MEDIA_CHECK_ENCODING_AES_KEY: 'junk' },
      { WECHAT_MEDIA_CHECK_CALLBACK_MODE: '', WECHAT_MEDIA_CHECK_ENCODING_AES_KEY: 'junk' },
      { WECHAT_MEDIA_CHECK_CALLBACK_MODE: 'secure' },
      { WECHAT_MEDIA_CHECK_CALLBACK_MODE: 'secure', WECHAT_MEDIA_CHECK_ENCODING_AES_KEY: FAKE_KEY },
    ]) {
      expect(
        contentSecurityEnvError(
          readContentSecurityEnv({ NODE_ENV: 'production', ENV_NAME: 'prod', ...source }),
        ),
      ).toBeUndefined();
    }
  });

  it('leaves the other settings and the production check untouched', () => {
    const base = readContentSecurityEnv({ NODE_ENV: 'production', ENV_NAME: 'prod' });
    const secure = readContentSecurityEnv({
      NODE_ENV: 'production',
      ENV_NAME: 'prod',
      WECHAT_MEDIA_CHECK_CALLBACK_MODE: 'secure',
      WECHAT_MEDIA_CHECK_ENCODING_AES_KEY: FAKE_KEY,
    });
    expect({ ...secure, callbackMode: 'plain', encodingAesKey: '' }).toEqual(base);
    expect(contentSecurityEnvError(secure)).toBeUndefined();
  });
});

describe('contentSecurityEnvError with ENV_NAME whitelist', () => {
  const PROD_ERROR = 'CONTENT_SECURITY_TEST_RESULT must not be set when NODE_ENV=production';

  function errorFor(source: Record<string, unknown>): string | undefined {
    return contentSecurityEnvError(readContentSecurityEnv(source));
  }

  it('allows the test switch when NODE_ENV=production and ENV_NAME=staging', () => {
    expect(
      errorFor({
        NODE_ENV: 'production',
        ENV_NAME: 'staging',
        CONTENT_SECURITY_TEST_RESULT: 'risky',
      }),
    ).toBeUndefined();
  });

  it('rejects the test switch when NODE_ENV=production and ENV_NAME=prod', () => {
    expect(
      errorFor({ NODE_ENV: 'production', ENV_NAME: 'prod', CONTENT_SECURITY_TEST_RESULT: 'risky' }),
    ).toBe(PROD_ERROR);
  });

  it('rejects the test switch when NODE_ENV=production and ENV_NAME is empty', () => {
    expect(
      errorFor({ NODE_ENV: 'production', ENV_NAME: '', CONTENT_SECURITY_TEST_RESULT: 'risky' }),
    ).toBe(PROD_ERROR);
    expect(errorFor({ NODE_ENV: 'production', CONTENT_SECURITY_TEST_RESULT: 'risky' })).toBe(
      PROD_ERROR,
    );
  });

  it('rejects the test switch when NODE_ENV=production and ENV_NAME is any other value', () => {
    for (const envName of ['production', 'Staging', 'staging ', 'preview']) {
      expect(
        errorFor({
          NODE_ENV: 'production',
          ENV_NAME: envName,
          CONTENT_SECURITY_TEST_RESULT: 'risky',
        }),
      ).toBe(PROD_ERROR);
    }
  });

  it('starts normally in prod when the test switch is not set', () => {
    expect(errorFor({ NODE_ENV: 'production', ENV_NAME: 'prod' })).toBeUndefined();
  });

  it('treats an empty-string test switch from compose as unset', () => {
    expect(
      errorFor({ NODE_ENV: 'production', ENV_NAME: 'prod', CONTENT_SECURITY_TEST_RESULT: '' }),
    ).toBeUndefined();
  });

  it('keeps allowing the test switch outside NODE_ENV=production regardless of ENV_NAME', () => {
    for (const nodeEnv of ['development', 'test', '']) {
      expect(
        errorFor({ NODE_ENV: nodeEnv, ENV_NAME: 'prod', CONTENT_SECURITY_TEST_RESULT: 'risky' }),
      ).toBeUndefined();
    }
  });
});

describe('injected faults only take effect on staging (CH-254 review ruling)', () => {
  const FAULTS = ['text_timeout', 'text_errcode', 'media_submit_failed'] as const;
  const PROD_ENV = {
    NODE_ENV: 'production',
    JWT_SECRET: 'a-production-secret-that-is-long-enough-254',
    DATABASE_URL: 'postgresql://cardhub@127.0.0.1:5432/cardhub',
    PUBLIC_WEB_ORIGIN: 'https://card-hub.app',
    CORS_ORIGIN: 'https://card-hub.app',
  };

  it.each(
    FAULTS.flatMap((fault) => ['prod', '', 'production', 'Staging'].map((name) => [fault, name])),
  )('refuses %s at startup when NODE_ENV=production and ENV_NAME=%j', (fault, envName) => {
    expect(() =>
      validateEnv({ ...PROD_ENV, ENV_NAME: envName, CONTENT_SECURITY_TEST_RESULT: fault }),
    ).toThrow('CONTENT_SECURITY_TEST_RESULT must not be set when NODE_ENV=production');
  });

  it.each(FAULTS)('accepts %s on staging', (fault) => {
    expect(() =>
      validateEnv({ ...PROD_ENV, ENV_NAME: 'staging', CONTENT_SECURITY_TEST_RESULT: fault }),
    ).not.toThrow();
  });
});
