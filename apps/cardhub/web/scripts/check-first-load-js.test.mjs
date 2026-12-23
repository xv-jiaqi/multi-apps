import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkFirstLoadJs } from './check-first-load-js.mjs';

const scriptPath = fileURLToPath(new URL('./check-first-load-js.mjs', import.meta.url));

function writeDist(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cardhub-first-load-js-'));
  mkdirSync(path.join(dir, 'assets'));
  for (const [relative, contents] of Object.entries(files)) {
    writeFileSync(path.join(dir, relative), contents);
  }
  return dir;
}

function isolatedPages() {
  return {
    'index.html':
      '<script type="module" src="/assets/index-aaa.js"></script>\n' +
      '<link rel="modulepreload" href="/assets/shared-bbb.js">',
    'assets/index-aaa.js': 'import "./shared-bbb.js";',
    'assets/shared-bbb.js': 'export const shell = 1;',
    'assets/search-ccc.js': 'import "./shared-bbb.js"; export const searchPage = 1;',
    'assets/series-detail-ddd.js': 'import "./shared-bbb.js"; export const seriesPage = 1;',
    'assets/en-us-eee.js': 'export const enUS = { "nav.home": "Home" };',
    'assets/admin-fff.js': 'export const admin = { "admin.users.title": "Users" };',
  };
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const passingDir = writeDist(isolatedPages());
try {
  const passed = checkFirstLoadJs(passingDir);
  assert(passed.ok, `expected isolation to pass, got: ${passed.failures.join('; ')}`);
} finally {
  rmSync(passingDir, { recursive: true, force: true });
}

const leaking = isolatedPages();
leaking['assets/search-ccc.js'] = 'import "./series-detail-ddd.js"; export const searchPage = 1;';
const leakingDir = writeDist(leaking);
try {
  const failed = checkFirstLoadJs(leakingDir);
  assert(!failed.ok, 'expected isolation to fail when search imports series-detail');
  assert(
    failed.failures.some((item) => item.includes('series-detail-ddd.js')),
    `expected the failure to name series-detail-ddd.js, got: ${failed.failures.join('; ')}`,
  );

  const cli = spawnSync(process.execPath, [scriptPath], {
    env: { ...process.env, CARDHUB_WEB_DIST: leakingDir },
    encoding: 'utf8',
  });
  assert(cli.status !== 0, 'expected the CLI to exit non-zero for a leak');
  assert(
    (cli.stderr ?? '').includes('series-detail-ddd.js'),
    `expected CLI stderr to name the leaked chunk, got: ${cli.stderr}`,
  );
  assert(
    (cli.stderr ?? '').includes('check-first-load-js:'),
    `expected CLI stderr to use the check-first-load-js prefix, got: ${cli.stderr}`,
  );
  console.info('check-first-load-js: fail-closed when search first-load includes series-detail');
  console.info(cli.stderr.trim());
} finally {
  rmSync(leakingDir, { recursive: true, force: true });
}

const reverse = isolatedPages();
reverse['assets/series-detail-ddd.js'] = 'import "./search-ccc.js"; export const seriesPage = 1;';
const reverseDir = writeDist(reverse);
try {
  const failed = checkFirstLoadJs(reverseDir);
  assert(!failed.ok, 'expected isolation to fail when series imports search');
  assert(
    failed.failures.some((item) => item.includes('search-ccc.js')),
    `expected the failure to name search-ccc.js, got: ${failed.failures.join('; ')}`,
  );
} finally {
  rmSync(reverseDir, { recursive: true, force: true });
}

console.info('check-first-load-js isolation tests passed');

for (const [label, mutate, expected] of [
  [
    'the entry imports the en-US copy',
    (files) => {
      files['assets/index-aaa.js'] = 'import "./shared-bbb.js"; import "./en-us-eee.js";';
    },
    'entry first-load graph must not include en-us-*.js',
  ],
  [
    'the en-US copy has no chunk of its own',
    (files) => {
      delete files['assets/en-us-eee.js'];
    },
    'expected exactly one en-us-*.js chunk',
  ],
  [
    'admin copy is in a shared first-load chunk',
    (files) => {
      files['assets/shared-bbb.js'] = 'export const d = { "admin.users.title": "Users" };';
    },
    'search first-load graph must not include admin.* copy',
  ],
]) {
  const files = isolatedPages();
  mutate(files);
  const dir = writeDist(files);
  try {
    const failed = checkFirstLoadJs(dir);
    assert(!failed.ok, `expected the check to fail when ${label}`);
    assert(
      failed.failures.some((item) => item.includes(expected)),
      `expected "${expected}" when ${label}, got: ${failed.failures.join('; ')}`,
    );
    console.info(`check-first-load-js: fail-closed when ${label}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const deleteReasonFiles = isolatedPages();
deleteReasonFiles['assets/shared-bbb.js'] =
  'export const d = { "admin.deleteReason.label": "Reason" };';
const deleteReasonDir = writeDist(deleteReasonFiles);
try {
  const passed = checkFirstLoadJs(deleteReasonDir);
  assert(passed.ok, `admin.deleteReason.* stays shared, got: ${passed.failures.join('; ')}`);
} finally {
  rmSync(deleteReasonDir, { recursive: true, force: true });
}

// Backlog item 14: the 240,000 B entry limit. Run against the real build when
// there is one (pnpm build runs the check before the tests), else a fixture.
const realDist = path.resolve(path.dirname(scriptPath), '..', 'dist');
const limitDir = existsSync(path.join(realDist, 'index.html'))
  ? realDist
  : writeDist(isolatedPages());
try {
  const runCli = (limit) =>
    spawnSync(process.execPath, [scriptPath], {
      env: {
        ...process.env,
        CARDHUB_WEB_DIST: limitDir,
        ...(limit === undefined ? {} : { CARDHUB_ENTRY_FIRST_LOAD_GZIP_MAX: String(limit) }),
      },
      encoding: 'utf8',
    });
  const current = runCli(undefined);
  assert(current.status === 0, `expected the current build to pass, got: ${current.stderr}`);
  const measured =
    /entry first load \(backlog 14, GNU gzip -6\): (\d+) B of (\d+) B, margin (-?\d+) B/.exec(
      current.stdout ?? '',
    );
  assert(
    measured,
    `expected the output to print the entry first load and its margin, got: ${current.stdout}`,
  );
  const [, size, max, margin] = measured.map(Number);
  assert(max === 240_000, `expected the limit to be 240,000 B, got ${max}`);
  assert(margin === max - size, `expected margin ${max - size}, got ${margin}`);

  const lowered = runCli(size - 1);
  assert(lowered.status !== 0, 'expected the CLI to fail when the limit is below the current size');
  assert(
    (lowered.stderr ?? '').includes(`entry first load ${size} B`) &&
      (lowered.stderr ?? '').includes('exceeds'),
    `expected the failure to name the current size, got: ${lowered.stderr}`,
  );

  const atSize = runCli(size);
  assert(
    atSize.status === 0,
    `expected the CLI to pass when the limit equals the current size, got: ${atSize.stderr}`,
  );

  const raised = runCli(999_999);
  assert(
    (raised.stdout ?? '').includes(`of 240000 B`),
    `expected a higher override not to raise the limit, got: ${raised.stdout}`,
  );
  console.info(
    `check-first-load-js: entry first load ${size} B (${limitDir === realDist ? 'real dist' : 'fixture'}); fails when the limit is ${size - 1} B`,
  );
} finally {
  if (limitDir !== realDist) rmSync(limitDir, { recursive: true, force: true });
}
