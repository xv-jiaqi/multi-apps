import { isCorsOriginAllowed, parseCorsOrigins } from './cors-origins';

const allowed = parseCorsOrigins(
  ' https://card-hub.app, tauri://localhost ,https://tauri.localhost,http://tauri.localhost,,',
);

describe('CORS allowlist parsing (item 30, AC30-1)', () => {
  it('splits on commas and trims entries, dropping empty ones', () => {
    expect(allowed).toEqual([
      'https://card-hub.app',
      'tauri://localhost',
      'https://tauri.localhost',
      'http://tauri.localhost',
    ]);
  });

  it.each([
    'https://card-hub.app',
    'tauri://localhost',
    'https://tauri.localhost',
    'http://tauri.localhost',
  ])('allows the exact origin %s', (origin) => {
    expect(isCorsOriginAllowed(allowed, origin)).toBe(true);
  });

  it.each([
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
    'https://tauri.localhos',
    'tauri:/',
    '',
  ])('rejects %j', (origin) => {
    expect(isCorsOriginAllowed(allowed, origin)).toBe(false);
  });

  it('rejects a missing Origin header', () => {
    expect(isCorsOriginAllowed(allowed, undefined)).toBe(false);
  });
});
