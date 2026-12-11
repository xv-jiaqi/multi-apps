import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import request from 'supertest';
import { createApp } from '../src/bootstrap/create-app';
import { sentryInitOptions } from '../src/common/sentry-options';

/**
 * Sentry's HTTP integration copies an inbound request body into
 * `request.data`. The auth mutations carry the plain-text password there, so
 * what finally leaves the process must hold no body at all, while the URL,
 * the method and the headers stay for debugging. Real Nest app, real
 * Sentry.init, every request sampled, the serialized envelope inspected.
 */

const probe = (label: string) => `${label}-${randomUUID()}`;
const USER_AGENT = 'sentry-body-probe/1';

describe('Sentry transactions of auth mutations carry no password', () => {
  const sent: string[] = [];
  let app: INestApplication;

  beforeAll(async () => {
    Sentry.init({
      ...sentryInitOptions(
        { SENTRY_DSN: 'https://public@o0.ingest.sentry.io/0', NODE_ENV: 'test' },
        (options) =>
          Sentry.createTransport(options, async (req) => {
            sent.push(typeof req.body === 'string' ? req.body : new TextDecoder().decode(req.body));
            return { statusCode: 200 };
          }),
      ),
      tracesSampleRate: 1,
    });
    app = await createApp();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await Sentry.close(2_000);
  });

  beforeEach(() => {
    sent.length = 0;
  });

  async function flushed(): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, 200));
    await Sentry.flush(2_000);
    return sent.join('\n');
  }

  function post(procedure: string, body: Record<string, unknown>, ip: string) {
    return request(app.getHttpServer())
      .post(`/trpc/${procedure}`)
      .set('Content-Type', 'application/json')
      .set('User-Agent', USER_AGENT)
      .set('X-Forwarded-For', ip)
      .send(body);
  }

  it('drops the password of a successful register and login, keeps url, method and headers', async () => {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
    const password = probe('PW-REGISTER');
    const email = `sentry-${suffix}@cardhub.test`;
    const username = `s${suffix}`;

    const registered = await post('auth.register', { email, username, password }, '203.0.113.31');
    expect(registered.status).toBe(200);
    const registerEnvelope = await flushed();
    expect(registerEnvelope).toContain('"type":"transaction"');
    expect(registerEnvelope).toContain('/trpc/auth.register');
    expect(registerEnvelope).toContain('"method":"POST"');
    expect(registerEnvelope).toContain(USER_AGENT);
    expect(registerEnvelope).not.toContain(password);

    sent.length = 0;
    const loggedIn = await post('auth.login', { identifier: username, password }, '203.0.113.32');
    expect(loggedIn.status).toBe(200);
    const loginEnvelope = await flushed();
    expect(loginEnvelope).toContain('"type":"transaction"');
    expect(loginEnvelope).toContain('/trpc/auth.login');
    expect(loginEnvelope).toContain('"method":"POST"');
    expect(loginEnvelope).toContain(USER_AGENT);
    expect(loginEnvelope).not.toContain(password);
  });

  it('drops the password of a login the validator rejects with 400', async () => {
    const password = probe('PW-LOGIN-400');
    const response = await post('auth.login', { identifier: '', password }, '203.0.113.33');
    expect(response.status).toBe(400);

    const envelope = await flushed();
    expect(envelope).toContain('/trpc/auth.login');
    expect(envelope).not.toContain(password);
  });
});
