import { z } from 'zod';
import { parseEncodingAesKey } from '../modules/content-security/wechat-crypto';

export const CONTENT_SECURITY_TEST_RESULTS = ['pass', 'review', 'risky'] as const;
export type ContentSecurityTestResult = (typeof CONTENT_SECURITY_TEST_RESULTS)[number];

/**
 * Failures the same switch can inject on dev/staging (CH-254 AC8-11), so the
 * degraded paths can be exercised without real WeChat credentials.
 * `media_submit_failed` passes the text and fails every media submit.
 */
export const CONTENT_SECURITY_TEST_FAULTS = [
  'text_timeout',
  'text_errcode',
  'media_submit_failed',
] as const;
export type ContentSecurityTestFault = (typeof CONTENT_SECURITY_TEST_FAULTS)[number];

/**
 * How WeChat's message push is configured in the mini-program console (CH-257).
 * Chosen by config, never by the request: a secure deployment never falls back
 * to the plain signature, and a plain one refuses security-mode requests.
 */
export const CALLBACK_MODES = ['plain', 'secure'] as const;
export type CallbackMode = (typeof CALLBACK_MODES)[number];

const callbackModeSchema = z.preprocess((value) => {
  if (value === undefined || value === null) return 'plain';
  if (typeof value !== 'string') return value;
  const trimmed = value.trim().toLowerCase();
  return trimmed === '' ? 'plain' : trimmed;
}, z.enum(CALLBACK_MODES));

const testSwitchSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') return value;
    const trimmed = value.trim().toLowerCase();
    return trimmed === '' ? null : trimmed;
  },
  z.enum([...CONTENT_SECURITY_TEST_RESULTS, ...CONTENT_SECURITY_TEST_FAULTS]).nullable(),
);

function isTestResult(value: string): value is ContentSecurityTestResult {
  return CONTENT_SECURITY_TEST_RESULTS.some((result) => result === value);
}

function envString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export interface ContentSecurityEnv {
  nodeEnv: string;
  /** Deploy environment name (e.g. `staging`, `prod`). Only `staging` may use the test switch in production. */
  envName: string;
  appId: string;
  appSecret: string;
  callbackToken: string;
  /** `WECHAT_MEDIA_CHECK_CALLBACK_MODE`: empty or unset is `plain`. */
  callbackMode: CallbackMode;
  /**
   * `WECHAT_MEDIA_CHECK_ENCODING_AES_KEY`, the EncodingAESKey of the message
   * push settings. A secret: never log it, send it to Sentry or commit it.
   */
  encodingAesKey: string;
  testResult: ContentSecurityTestResult | null;
  /** Injected failure; `media_submit_failed` also sets `testResult` to `pass`. */
  testFault: ContentSecurityTestFault | null;
  credentialsConfigured: boolean;
}

export function readContentSecurityEnv(
  source: Record<string, unknown> = process.env,
): ContentSecurityEnv {
  const parsedTest = testSwitchSchema.safeParse(source.CONTENT_SECURITY_TEST_RESULT);
  if (!parsedTest.success) {
    throw new Error(
      'CONTENT_SECURITY_TEST_RESULT must be empty or one of: pass, review, risky, ' +
        'text_timeout, text_errcode, media_submit_failed',
    );
  }
  const parsedMode = callbackModeSchema.safeParse(source.WECHAT_MEDIA_CHECK_CALLBACK_MODE);
  if (!parsedMode.success) {
    // The rejected value is not echoed back.
    throw new Error('WECHAT_MEDIA_CHECK_CALLBACK_MODE must be empty, plain or secure');
  }
  const testSwitch = parsedTest.data;
  const testResult: ContentSecurityTestResult | null =
    testSwitch === null
      ? null
      : isTestResult(testSwitch)
        ? testSwitch
        : testSwitch === 'media_submit_failed'
          ? 'pass'
          : null;
  const testFault: ContentSecurityTestFault | null =
    testSwitch === null || isTestResult(testSwitch) ? null : testSwitch;

  const appId = envString(source.WECHAT_APP_ID);
  const appSecret = envString(source.WECHAT_APP_SECRET);
  return {
    nodeEnv: envString(source.NODE_ENV),
    envName: typeof source.ENV_NAME === 'string' ? source.ENV_NAME : '',
    appId,
    appSecret,
    callbackToken: envString(source.WECHAT_MEDIA_CHECK_CALLBACK_TOKEN),
    callbackMode: parsedMode.data,
    encodingAesKey: envString(source.WECHAT_MEDIA_CHECK_ENCODING_AES_KEY),
    testResult,
    testFault,
    credentialsConfigured: appId.length > 0 && appSecret.length > 0,
  };
}

export function contentSecurityEnvError(config: ContentSecurityEnv): string | undefined {
  // Whitelist: staging opts in. Every other ENV_NAME (empty, `prod`, anything else) fails closed.
  if (
    config.nodeEnv === 'production' &&
    (config.testResult !== null || config.testFault !== null) &&
    config.envName !== 'staging'
  ) {
    return 'CONTENT_SECURITY_TEST_RESULT must not be set when NODE_ENV=production';
  }
  // CH-257: a key that is set must be usable in secure mode. A missing key is not a
  // startup error (secure callbacks then get 401), so a default plain deploy never fails here.
  if (
    config.callbackMode === 'secure' &&
    config.encodingAesKey !== '' &&
    parseEncodingAesKey(config.encodingAesKey) === null
  ) {
    return 'WECHAT_MEDIA_CHECK_ENCODING_AES_KEY must be 43 base64 characters (32 bytes)';
  }
  return undefined;
}
