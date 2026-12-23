import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { connectSrcSources, parseEnvFile, validateTauriApiUrl } from './check-tauri-api-url.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const conf = JSON.parse(
  readFileSync(path.join(webRoot, '../native/src-tauri/tauri.conf.json'), 'utf8'),
);
const csp = conf.app.security.csp;

function repoEnv(extra = {}) {
  const env = { ...process.env };
  delete env.VITE_TRPC_URL_TAURI;
  delete env.VITE_TRPC_URL;
  return { ...env, ...extra };
}

const check = (tauriUrl, extra = {}) =>
  validateTauriApiUrl({ mode: 'production', tauriUrl, csp, ...extra });

test('accepts the production Tauri API URL', () => {
  assert.deepEqual(check('https://api.card-hub.app/trpc'), []);
});

for (const bad of [
  '/api/trpc',
  '/trpc',
  'api.card-hub.app/trpc',
  'http://api.card-hub.app/trpc',
  'http://localhost:4000/trpc',
  'https://localhost:4000/trpc',
  'https://api-staging.card-hub.app/trpc',
  'https://api.card-hub.app',
  '',
]) {
  test('production rejects ' + JSON.stringify(bad), () => {
    assert.ok(check(bad).length > 0);
  });
}

test('production rejects a relative fallback from VITE_TRPC_URL', () => {
  assert.ok(check('', { fallbackUrl: '/api/trpc' }).length > 0);
});

test('staging accepts the staging API URL and rejects localhost', () => {
  assert.deepEqual(
    validateTauriApiUrl({
      mode: 'staging',
      tauriUrl: 'https://api-staging.card-hub.app/trpc',
      csp,
    }),
    [],
  );
  assert.ok(
    validateTauriApiUrl({ mode: 'staging', tauriUrl: 'http://localhost:4000/trpc', csp }).length >
      0,
  );
});

test('reports a CSP connect-src that does not list the API origin', () => {
  const withoutApi = csp.replace(' https://api.card-hub.app ', ' ');
  assert.notEqual(withoutApi, csp);
  assert.ok(
    check('https://api.card-hub.app/trpc', { csp: withoutApi }).some((p) =>
      p.includes('connect-src'),
    ),
  );
});

test('a wildcard or prefix in connect-src does not count as an exact match', () => {
  const wildcard = csp.replace('https://api.card-hub.app ', 'https://*.card-hub.app ');
  assert.ok(check('https://api.card-hub.app/trpc', { csp: wildcard }).length > 0);
});

test('the committed production and staging env files pass against tauri.conf.json', () => {
  const prod = parseEnvFile(readFileSync(path.join(webRoot, '.env.production'), 'utf8'));
  const staging = parseEnvFile(readFileSync(path.join(webRoot, '.env.staging'), 'utf8'));
  assert.deepEqual(
    validateTauriApiUrl({
      mode: 'production',
      tauriUrl: prod.VITE_TRPC_URL_TAURI,
      fallbackUrl: prod.VITE_TRPC_URL,
      csp,
    }),
    [],
  );
  assert.deepEqual(
    validateTauriApiUrl({
      mode: 'staging',
      tauriUrl: staging.VITE_TRPC_URL_TAURI,
      fallbackUrl: staging.VITE_TRPC_URL,
      csp,
    }),
    [],
  );
});

test('connectSrcSources reads only the connect-src directive', () => {
  assert.deepEqual(
    connectSrcSources(
      "default-src 'self'; connect-src 'self' https://a.example; img-src https://b.example",
    ),
    ["'self'", 'https://a.example'],
  );
});

test('the CLI passes on the repository configuration', () => {
  const result = spawnSync(process.execPath, [path.join(here, 'check-tauri-api-url.mjs')], {
    encoding: 'utf8',
    env: repoEnv(),
  });
  assert.equal(result.status, 0, result.stderr);
});

test('the CLI fails when the environment overrides the URL with a relative path', () => {
  const result = spawnSync(process.execPath, [path.join(here, 'check-tauri-api-url.mjs')], {
    encoding: 'utf8',
    env: repoEnv({ VITE_TRPC_URL_TAURI: '/api/trpc' }),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /relative path/);
});

test('checkCsp false skips only the CSP comparison', () => {
  assert.deepEqual(check('https://api.card-hub.app/trpc', { csp: undefined, checkCsp: false }), []);
  assert.ok(check('/api/trpc', { csp: undefined, checkCsp: false }).length > 0);
});

for (const mode of ['development', 'prod', '']) {
  test('the CLI rejects unknown mode ' + JSON.stringify(mode) + ' with exit 1', () => {
    const result = spawnSync(
      process.execPath,
      [path.join(here, 'check-tauri-api-url.mjs'), '--mode', mode],
      { encoding: 'utf8', env: repoEnv() },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unknown mode/);
  });
}

test('the CLI rejects --mode without a value', () => {
  const result = spawnSync(
    process.execPath,
    [path.join(here, 'check-tauri-api-url.mjs'), '--mode'],
    {
      encoding: 'utf8',
      env: repoEnv(),
    },
  );
  assert.equal(result.status, 1);
});

function runCli(args) {
  return spawnSync(
    process.execPath,
    [path.join(here, 'check-tauri-api-url.mjs'), ...args],
    { encoding: 'utf8', env: repoEnv() },
  );
}

for (const mode of ['production', 'staging']) {
  test('the CLI accepts --mode=' + mode + ' and checks that mode', () => {
    const result = runCli(['--mode=' + mode]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp('ok \\(' + mode + '[),]'));
  });
}

test('the CLI rejects an unknown mode written as --mode=prod', () => {
  const result = runCli(['--mode=prod']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unknown mode prod/);
});

test('the CLI rejects --mode= without a value', () => {
  const result = runCli(['--mode=']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /needs a value/);
});

for (const args of [['--modes', 'staging'], ['staging'], ['--mode', 'staging', '--verbose']]) {
  test('the CLI rejects the unknown argument in ' + JSON.stringify(args), () => {
    const result = runCli(args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unknown argument/);
  });
}

test('the CLI rejects --mode given twice', () => {
  const result = runCli(['--mode', 'staging', '--mode=production']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /more than once/);
});

test('--mode=staging checks the staging URL, not the production one', () => {
  const result = spawnSync(
    process.execPath,
    [path.join(here, 'check-tauri-api-url.mjs'), '--mode=staging'],
    {
      encoding: 'utf8',
      env: repoEnv({ VITE_TRPC_URL_TAURI: 'https://api.card-hub.app/trpc' }),
    },
  );
  assert.equal(result.status, 1);
});
