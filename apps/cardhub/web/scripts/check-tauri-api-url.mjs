#!/usr/bin/env node
/**
 * Item 30 (CH-303): the Tauri production build must call the production API at
 * https://api.card-hub.app/trpc, never localhost or a relative path such as
 * /api/trpc (web same-origin routing from #360 does not apply to Tauri). The
 * API origin must also be listed exactly in the Tauri CSP `connect-src`.
 *
 * Runs after `vite build` for production and staging modes. Staging builds are
 * checked against https://api-staging.card-hub.app/trpc.
 *
 *   node scripts/check-tauri-api-url.mjs [--mode production|staging]
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const EXPECTED_TAURI_TRPC_URL = {
  production: 'https://api.card-hub.app/trpc',
  staging: 'https://api-staging.card-hub.app/trpc',
};

/** Minimal .env parser: KEY=VALUE, optional quotes, # comments. */
export function parseEnvFile(text) {
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

/** Returns the `connect-src` sources of a CSP string. */
export function connectSrcSources(csp) {
  if (typeof csp !== 'string') return [];
  for (const directive of csp.split(';')) {
    const parts = directive.trim().split(/\s+/);
    if (parts[0] === 'connect-src') return parts.slice(1);
  }
  return [];
}

/**
 * Validates the Tauri tRPC URL for a build mode. Returns a list of problems;
 * an empty list means the configuration is valid.
 */
export function validateTauriApiUrl({ mode, tauriUrl, fallbackUrl, csp, checkCsp = true }) {
  const problems = [];
  const expected = EXPECTED_TAURI_TRPC_URL[mode];
  if (!expected) return ['unsupported mode: ' + mode];

  const value = (tauriUrl ?? '').trim() || (fallbackUrl ?? '').trim();
  if (!value) {
    problems.push('VITE_TRPC_URL_TAURI is not set for the ' + mode + ' Tauri build');
    return problems;
  }
  if (value.startsWith('/')) {
    problems.push('VITE_TRPC_URL_TAURI must be absolute, got relative path ' + value);
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    if (!problems.length) problems.push('VITE_TRPC_URL_TAURI is not an absolute URL: ' + value);
    return problems;
  }
  if (parsed.protocol !== 'https:') {
    problems.push('VITE_TRPC_URL_TAURI must use https in a ' + mode + ' build, got ' + value);
  }
  if (['localhost', '127.0.0.1', '[::1]', '10.0.2.2'].includes(parsed.hostname)) {
    problems.push('VITE_TRPC_URL_TAURI must not point at a local host in a ' + mode + ' build');
  }
  if (value !== expected) {
    problems.push(
      'VITE_TRPC_URL_TAURI for the ' + mode + ' Tauri build must be ' + expected + ', got ' + value,
    );
  }
  if (checkCsp === false) return problems;
  const sources = connectSrcSources(csp);
  if (!sources.includes(parsed.origin)) {
    problems.push('tauri.conf.json CSP connect-src does not list ' + parsed.origin + ' exactly');
  }
  return problems;
}

function readOptional(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Reads --mode <value> or --mode=<value>. No --mode means production.
 * Any other argument, a repeated --mode, or --mode without a value is an
 * error, so a misspelled flag cannot silently fall back to production.
 */
export function parseModeArgs(args) {
  let mode;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    let value;
    if (arg === '--mode') {
      value = args[i + 1];
      i += 1;
      if (value === undefined || value.startsWith('--')) {
        return { error: '--mode needs a value' };
      }
    } else if (arg.startsWith('--mode=')) {
      value = arg.slice('--mode='.length);
      if (value === '') {
        return { error: '--mode= needs a value' };
      }
    } else {
      return { error: 'unknown argument ' + arg };
    }
    if (mode !== undefined) {
      return { error: '--mode given more than once' };
    }
    mode = value;
  }
  return { mode: mode ?? 'production' };
}

function main() {
  const parsed = parseModeArgs(process.argv.slice(2));
  if (parsed.error !== undefined) {
    console.error('tauri api url check: ' + parsed.error);
    process.exit(1);
  }
  const mode = parsed.mode;
  if (!Object.hasOwn(EXPECTED_TAURI_TRPC_URL, mode ?? '')) {
    console.error(
      'tauri api url check: unknown mode ' +
        mode +
        '; expected one of ' +
        Object.keys(EXPECTED_TAURI_TRPC_URL).join(', '),
    );
    process.exit(1);
  }
  // Same precedence as Vite for the mode: process env overrides .env files,
  // .env.[mode].local > .env.[mode] > .env.local > .env.
  const fileEnv = {};
  for (const name of ['.env', '.env.local', '.env.' + mode, '.env.' + mode + '.local']) {
    Object.assign(fileEnv, parseEnvFile(readOptional(path.join(webRoot, name))));
  }
  const pick = (key) => (process.env[key] !== undefined ? process.env[key] : fileEnv[key]);
  // The web Docker image is built from a pruned workspace without apps/cardhub/native.
  // There the URL is still validated; the CSP comparison runs wherever tauri.conf.json
  // exists (repo checkout, Tauri builds) and in the unit tests.
  const confPath = path.join(webRoot, '../native/src-tauri/tauri.conf.json');
  const hasConf = existsSync(confPath);
  const conf = hasConf ? JSON.parse(readFileSync(confPath, 'utf8')) : undefined;
  const problems = validateTauriApiUrl({
    mode,
    tauriUrl: pick('VITE_TRPC_URL_TAURI'),
    fallbackUrl: pick('VITE_TRPC_URL'),
    csp: conf?.app?.security?.csp,
    checkCsp: hasConf,
  });
  if (problems.length) {
    for (const problem of problems) console.error('tauri api url check: ' + problem);
    process.exit(1);
  }
  console.log(
    'tauri api url check: ok (' +
      mode +
      (hasConf ? '' : ', CSP not compared: tauri.conf.json absent') +
      ')',
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
