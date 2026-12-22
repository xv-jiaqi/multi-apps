import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { createApp as CreateApp } from '../src/bootstrap/create-app';

const ALLOWED = [
  'https://card-hub.app',
  'tauri://localhost',
  'https://tauri.localhost',
  'http://tauri.localhost',
];
const TAURI_ORIGINS = ['tauri://localhost', 'https://tauri.localhost', 'http://tauri.localhost'];
const REJECTED = [
  'https://tauri.localhost.evil.com',
  'http://tauri.localhost.evil.com',
  'http://evil.com',
  'https://card-hub.app.evil.com',
  'null',
  'tauri://localhost/',
  'TAURI://localhost',
  'https://TAURI.localhost',
  'https://tauri.localhost:444',
  'tauri://localhost.evil',
];

describe('CORS allowlist with the Tauri origins (item 30, AC30-1)', () => {
  let app: INestApplication;
  const previous = process.env.CORS_ORIGIN;

  beforeAll(async () => {
    process.env.CORS_ORIGIN = ALLOWED.join(',');
    // ConfigModule.forRoot validates env when app.module is imported, so load the app after setting it.
    const { createApp }: { createApp: typeof CreateApp } =
      await import('../src/bootstrap/create-app');
    app = await createApp();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    if (previous === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = previous;
  });

  it.each(TAURI_ORIGINS)('preflight from %s echoes that origin', async (origin) => {
    const res = await request(app.getHttpServer())
      .options('/trpc/health.ping')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,authorization');
    expect(res.headers['access-control-allow-origin']).toBe(origin);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it.each([...TAURI_ORIGINS, 'https://card-hub.app'])(
    'actual request from %s echoes that origin',
    async (origin) => {
      const res = await request(app.getHttpServer()).get('/health').set('Origin', origin);
      expect(res.status).toBe(200);
      expect(res.headers['access-control-allow-origin']).toBe(origin);
    },
  );

  it.each(REJECTED)('preflight from %s gets no allow-origin header', async (origin) => {
    const res = await request(app.getHttpServer())
      .options('/trpc/health.ping')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'POST');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each(REJECTED)('actual request from %s gets no allow-origin header', async (origin) => {
    const res = await request(app.getHttpServer()).get('/health').set('Origin', origin);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
