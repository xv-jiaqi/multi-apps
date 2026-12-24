#!/usr/bin/env node
/**
 * Item 19 proof: with the API on the web origin under /api, the series page's
 * first API request (series.bySlug,cards.listBySeries) reuses the connection
 * that loaded the HTML document. Control: with the API on its own origin the
 * two requests use two connections.
 *
 * Local rig, nothing outside this machine:
 * - Caddy (TLS, HTTP/2) in front of the built web dist and the built API.
 *   same-origin: https://web.test  -> /  web dist, /api/trpc/*  API (/api stripped)
 *   cross-origin: https://webx.test -> web dist, https://api.test -> API
 * - Headless Chromium (Playwright) with a fresh context per run; CDP Network
 *   events give each response's connectionId, remote address and protocol.
 *
 * Usage (after building api and web, with the e2e database migrated + seeded):
 *   node apps/cardhub/e2e/same-origin-connection.mjs
 * Env: CADDY_BIN (default: caddy on PATH), DATABASE_URL, REDIS_HOST/PORT,
 *      PROOF_OUT (directory for the JSON result and screenshots).
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const webDir = path.join(repoRoot, 'apps/cardhub/web');
const apiDir = path.join(repoRoot, 'apps/cardhub/api');
const require = createRequire(path.join(here, 'package.json'));
const { chromium } = require('@playwright/test');

const HTTPS_PORT = Number(process.env.PROOF_HTTPS_PORT ?? 19443);
const API_PORT = Number(process.env.PROOF_API_PORT ?? 4101);
const WORK = process.env.PROOF_WORK ?? '/tmp/cardhub-same-origin-proof';
const OUT = process.env.PROOF_OUT ?? path.join(WORK, 'out');
const SERIES = process.env.PROOF_SERIES ?? 'celestial-dawn';
const RUNS = Number(process.env.PROOF_RUNS ?? 3);

function caddyBin() {
  if (process.env.CADDY_BIN) return process.env.CADDY_BIN;
  const found = spawnSync('sh', ['-c', 'command -v caddy'], { encoding: 'utf8' }).stdout.trim();
  if (!found) throw new Error('caddy not found: set CADDY_BIN to a Caddy binary');
  return found;
}

function prepareWebRoot(name, trpcUrl) {
  const root = path.join(WORK, name);
  rmSync(root, { recursive: true, force: true });
  cpSync(path.join(webDir, 'dist'), root, { recursive: true });
  const result = spawnSync(
    'sh',
    [path.join(webDir, 'docker-entrypoint.d/10-cardhub-runtime-config.sh')],
    {
      env: {
        ...process.env,
        TRPC_URL: trpcUrl,
        CARDHUB_CONFIG_FILE: path.join(root, 'config.js'),
        CARDHUB_ROBOTS_FILE: path.join(root, 'robots.txt'),
        CARDHUB_INDEX_FILE: path.join(root, 'index.html'),
        CARDHUB_CSP_SCRIPT_HASHES_FILE: path.join(root, 'csp-script-hashes.txt'),
        CARDHUB_SECURITY_HEADERS_FILE: path.join(WORK, name + '-headers.inc'),
        CARDHUB_PRECONNECT_HEADERS_FILE: path.join(WORK, name + '-preconnect.inc'),
      },
      encoding: 'utf8',
    },
  );
  if (result.status !== 0)
    throw new Error('entrypoint failed for ' + trpcUrl + ': ' + result.stderr);
  return root;
}

function caddyfile(sameRoot, crossRoot) {
  const lines = [
    '{',
    '\tauto_https disable_redirects',
    '\thttps_port ' + HTTPS_PORT,
    '\thttp_port ' + (HTTPS_PORT + 1),
    '\tadmin off',
    '\tskip_install_trust',
    '\tservers {',
    '\t\tprotocols h1 h2',
    '\t}',
    '}',
    '',
    '(cardhub_upstream) {',
    '\t@cardhub_read method GET HEAD',
    '\treverse_proxy @cardhub_read {args[0]} {',
    '\t\tlb_try_duration 5s',
    '\t\tlb_try_interval 250ms',
    '\t\tlb_retry_match {',
    '\t\t\tmethod GET HEAD',
    '\t\t}',
    '\t}',
    '\treverse_proxy {args[0]} {',
    '\t\tlb_try_duration 0s',
    '\t}',
    '}',
    '',
    '# Same origin: only /api/trpc/* goes to the API, with /api stripped.',
    '# handle_path /api/trpc/* would strip /api/trpc and the API would see /<proc>.',
    'web.test:' + HTTPS_PORT + ' {',
    '\ttls internal',
    '\thandle /api/trpc/* {',
    '\t\turi strip_prefix /api',
    '\t\timport cardhub_upstream 127.0.0.1:' + API_PORT,
    '\t}',
    '\thandle {',
    '\t\troot * ' + sameRoot,
    '\t\ttry_files {path} /index.html',
    '\t\tfile_server',
    '\t}',
    '}',
    '',
    '# Control: web and API on different host names (separate certificates).',
    'webx.test:' + HTTPS_PORT + ' {',
    '\ttls internal',
    '\troot * ' + crossRoot,
    '\ttry_files {path} /index.html',
    '\tfile_server',
    '}',
    'api.test:' + HTTPS_PORT + ' {',
    '\ttls internal',
    '\treverse_proxy 127.0.0.1:' + API_PORT,
    '}',
    '',
  ];
  return lines.join('\n');
}

async function waitFor(url, tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('timed out waiting for ' + url);
}

async function measure(browser, label, origin) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'zh-CN' });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  const responses = [];
  cdp.on('Network.responseReceived', (e) => {
    responses.push({
      url: e.response.url,
      type: e.type,
      status: e.response.status,
      connectionId: e.response.connectionId,
      connectionReused: e.response.connectionReused,
      remoteIPAddress: e.response.remoteIPAddress,
      remotePort: e.response.remotePort,
      protocol: e.response.protocol,
    });
  });
  await page.goto(origin + '/series/' + SERIES, { waitUntil: 'load' });
  // The early-start batch can finish before a response listener is attached,
  // so the batch is read from the CDP responses recorded since navigation.
  await page.locator('a[href^="/cards/"]').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, label + '.png') });
  await context.close();

  const doc = responses.find((r) => r.type === 'Document');
  const batch = responses.find((r) =>
    decodeURIComponent(r.url).includes('series.bySlug,cards.listBySeries'),
  );
  if (!doc || !batch) throw new Error(label + ': missing document or batch response');
  return {
    label,
    document: doc,
    firstCardBatch: batch,
    sameConnection: doc.connectionId === batch.connectionId,
    apiResponses: responses
      .filter((r) => r.url.includes('/trpc/'))
      .map((r) => ({
        url: r.url.split('?')[0],
        connectionId: r.connectionId,
        protocol: r.protocol,
      })),
  };
}

const children = [];
function start(cmd, args, opts) {
  const child = spawn(cmd, args, { stdio: 'ignore', ...opts });
  children.push(child);
  return child;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(WORK, { recursive: true });
  for (const f of ['apps/cardhub/web/dist/index.html', 'apps/cardhub/api/dist/main.js']) {
    if (!existsSync(path.join(repoRoot, f))) throw new Error('missing ' + f + '; build first');
  }
  const sameRoot = prepareWebRoot('web-same', '/api/trpc');
  const crossRoot = prepareWebRoot('web-cross', 'https://api.test:' + HTTPS_PORT + '/trpc');
  const cfg = path.join(WORK, 'Caddyfile');
  writeFileSync(cfg, caddyfile(sameRoot, crossRoot));

  start(process.execPath, ['dist/main.js'], {
    cwd: apiDir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(API_PORT),
      CORS_ORIGIN: 'https://webx.test:' + HTTPS_PORT + ',https://web.test:' + HTTPS_PORT,
    },
  });
  await waitFor('http://127.0.0.1:' + API_PORT + '/health');

  start(caddyBin(), ['run', '--config', cfg, '--adapter', 'caddyfile'], {
    cwd: WORK,
    env: {
      ...process.env,
      XDG_DATA_HOME: path.join(WORK, 'caddy-data'),
      XDG_CONFIG_HOME: path.join(WORK, 'caddy-config'),
    },
  });
  await new Promise((r) => setTimeout(r, 2500));

  const browser = await chromium.launch({
    // PROOF_CHROMIUM: optional Chrome/Chromium binary when Playwright's own is absent.
    ...(process.env.PROOF_CHROMIUM ? { executablePath: process.env.PROOF_CHROMIUM } : {}),
    args: [
      '--host-resolver-rules=MAP web.test 127.0.0.1, MAP webx.test 127.0.0.1, MAP api.test 127.0.0.1',
    ],
  });
  const results = [];
  try {
    for (let i = 1; i <= RUNS; i += 1) {
      for (const [label, origin] of [
        ['same-origin-' + i, 'https://web.test:' + HTTPS_PORT],
        ['cross-origin-' + i, 'https://webx.test:' + HTTPS_PORT],
      ]) {
        try {
          results.push(await measure(browser, label, origin));
        } catch (error) {
          // A run that never shows cards (for example the /api/trpc/* route is
          // gone and the batch gets index.html) is a failed run, named here.
          const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
          results.push({ label, error: message, sameConnection: null });
        }
      }
    }
  } finally {
    await browser.close();
  }

  const lines = [];
  const failures = [];
  for (const r of results) {
    if (r.error !== undefined) {
      lines.push(r.label.padEnd(16) + ' RUN FAILED: ' + r.error);
      failures.push(r.label + ' (run failed: ' + r.error + ')');
      continue;
    }
    const d = r.document;
    const b = r.firstCardBatch;
    lines.push(
      r.label.padEnd(16) +
        ' doc ' +
        new URL(d.url).host +
        ' conn=' +
        d.connectionId +
        ' ' +
        d.protocol +
        ' | batch ' +
        new URL(b.url).host +
        new URL(b.url).pathname +
        ' conn=' +
        b.connectionId +
        ' reused=' +
        b.connectionReused +
        ' ' +
        b.protocol +
        ' | same connection: ' +
        (r.sameConnection ? 'YES' : 'NO'),
    );
  }
  const same = results.filter((r) => r.label.startsWith('same-origin'));
  const cross = results.filter((r) => r.label.startsWith('cross-origin'));
  for (const r of same) {
    if (r.error === undefined && !r.sameConnection) {
      failures.push(
        r.label +
          ' (same-origin: document conn=' +
          r.document.connectionId +
          ', first card batch conn=' +
          r.firstCardBatch.connectionId +
          ', expected the same connection)',
      );
    }
  }
  for (const r of cross) {
    if (r.error === undefined && r.sameConnection) {
      failures.push(
        r.label +
          ' (control: document conn=' +
          r.document.connectionId +
          ', first card batch conn=' +
          r.firstCardBatch.connectionId +
          ', expected different connections)',
      );
    }
  }
  const ok = failures.length === 0;
  for (const f of failures) lines.push('MISMATCH ' + f);
  lines.push(ok ? 'PROOF PASSED' : 'PROOF FAILED');
  writeFileSync(path.join(OUT, 'connections.json'), JSON.stringify(results, null, 2) + '\n');
  writeFileSync(path.join(OUT, 'connections.txt'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  if (!ok) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const child of children) child.kill('SIGTERM');
  });
