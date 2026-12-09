import { randomUUID } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import { SentryExceptionFilter } from './sentry-exception.filter';
import { sentryInitOptions } from './sentry-options';

/**
 * A 5xx on the WeChat callback or on a tRPC GET must not put the query
 * string in a Sentry event: the signed parameters are replayable for 300 s
 * and `?input=` carries the procedure payload (CH-254 re-review).
 */

const probe = (label: string) => `${label}-${randomUUID()}`;
const SIGNATURE = probe('sig');
const TIMESTAMP = String(1_700_000_000 + Math.floor(Math.random() * 1e6));
const NONCE = probe('nonce');
const ECHOSTR = probe('echo');
const INPUT = probe('payload');
const CALLBACK_QUERY = new URLSearchParams({
  signature: SIGNATURE,
  timestamp: TIMESTAMP,
  nonce: NONCE,
  echostr: ECHOSTR,
}).toString();
const TRPC_QUERY = new URLSearchParams({
  batch: '1',
  input: JSON.stringify({ 0: INPUT }),
}).toString();

function hostFor(url: string): ArgumentsHost {
  const response = { status: jest.fn().mockReturnValue({ json: jest.fn() }) };
  const request = { originalUrl: url, method: 'GET' };
  return {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ArgumentsHost;
}

describe('SentryExceptionFilter with a real Sentry client', () => {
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

  beforeEach(() => {
    envelopes.length = 0;
  });

  afterAll(async () => {
    await Sentry.close(2_000);
  });

  /** Everything the event says except the stack frames' source context. */
  function sentErrorEvents(): string {
    return envelopes
      .flatMap((envelope) => envelope.split('\n'))
      .flatMap((line) => {
        try {
          const parsed: unknown = JSON.parse(line);
          return typeof parsed === 'object' && parsed !== null && 'request' in parsed
            ? [parsed]
            : [];
        } catch {
          return [];
        }
      })
      .map((event) => JSON.stringify({ ...event, exception: undefined }))
      .join('\n');
  }

  async function report(url: string): Promise<string> {
    const [path, query = ''] = url.split('?');
    Sentry.withScope((scope) => {
      // What the HTTP server integration records for the request being served.
      scope.setSDKProcessingMetadata({
        normalizedRequest: { method: 'GET', url: `http://api.test${path}`, query_string: query },
      });
      new SentryExceptionFilter().catch(new ServiceUnavailableException(), hostFor(url));
    });
    await Sentry.flush(2_000);
    return sentErrorEvents();
  }

  it('keeps signature, timestamp, nonce and echostr out of a callback 503', async () => {
    const sent = await report(`/internal/wechat/media-check?${CALLBACK_QUERY}`);
    expect(sent).toContain('"path":"/internal/wechat/media-check"');
    for (const leak of [SIGNATURE, TIMESTAMP, NONCE, ECHOSTR]) {
      expect(sent).not.toContain(leak);
    }
  });

  it('keeps ?input= of a tRPC GET out of the event', async () => {
    const sent = await report(`/trpc/forum.topics.list?${TRPC_QUERY}`);
    expect(sent).toContain('"path":"/trpc/forum.topics.list"');
    expect(sent).not.toContain(INPUT);
    expect(sent).not.toContain(encodeURIComponent(INPUT));
  });
});
