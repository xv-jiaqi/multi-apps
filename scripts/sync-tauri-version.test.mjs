import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parseVersionTag, readVersions } from './sync-tauri-version.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const script = path.join(here, 'sync-tauri-version.mjs');
const FILES = [
  'apps/cardhub/native/package.json',
  'apps/cardhub/native/src-tauri/tauri.conf.json',
  'apps/cardhub/native/src-tauri/Cargo.toml',
  'apps/cardhub/native/src-tauri/Cargo.lock',
];

function withCopy(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'tauri-version-'));
  for (const file of FILES) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    cpSync(path.join(repoRoot, file), path.join(dir, file));
  }
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const run = (dir, ...args) =>
  spawnSync(process.execPath, [script, '--root', dir, ...args], { encoding: 'utf8' });

const snapshot = (dir) => FILES.map((file) => readFileSync(path.join(dir, file), 'utf8'));

for (const tag of ['v0.1.0', '0.1.0', 'v1.2.3-beta.1', '2.0.0+build.5']) {
  test('accepts semver tag ' + tag, () => {
    assert.equal(parseVersionTag(tag), tag.replace(/^v/, ''));
  });
}

for (const tag of [
  '',
  'v',
  '1.2',
  '1.2.3.4',
  '01.2.3',
  'v1.2.x',
  'release-1.2.3',
  'v1.2.3-',
  '1.2.3-01',
]) {
  test('rejects invalid tag ' + JSON.stringify(tag), () => {
    assert.equal(parseVersionTag(tag), undefined);
  });
}

test('write mode syncs all four files and keeps everything else byte-identical', () => {
  withCopy((dir) => {
    const before = snapshot(dir);
    const result = run(dir, 'v0.3.1');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
      readVersions(dir).map((entry) => entry.version),
      ['0.3.1', '0.3.1', '0.3.1', '0.3.1'],
    );
    const after = snapshot(dir);
    before.forEach((text, index) => {
      const beforeLines = text.split('\n');
      const afterLines = after[index].split('\n');
      assert.equal(afterLines.length, beforeLines.length);
      const changed = beforeLines
        .map((line, i) => (line === afterLines[i] ? undefined : [line, afterLines[i]]))
        .filter(Boolean);
      assert.equal(changed.length, 1, FILES[index]);
      assert.match(changed[0][1], /0\.3\.1/);
    });
    assert.equal(run(dir, '--check', 'v0.3.1').status, 0);
    assert.equal(run(dir, '--check', '0.3.1').status, 0);
  });
});

function readVersionsFromText(text, file) {
  if (file.endsWith('Cargo.toml')) return /^version = "([^"]*)"/m.exec(text)[1];
  if (file.endsWith('Cargo.lock')) return /name = "cardhub"\nversion = "([^"]*)"/.exec(text)[1];
  return /"version": "([^"]*)"/.exec(text)[1];
}

test('Cargo.toml dependency versions are not touched', () => {
  withCopy((dir) => {
    const file = path.join(dir, 'apps/cardhub/native/src-tauri/Cargo.toml');
    const depsBefore = readFileSync(file, 'utf8')
      .split('\n')
      .filter((l) => /^(tauri|tauri-plugin-sql|tauri-build) = /.test(l));
    assert.equal(depsBefore.length, 3);
    run(dir, 'v9.9.9');
    const toml = readFileSync(file, 'utf8');
    assert.deepEqual(
      toml.split('\n').filter((l) => /^(tauri|tauri-plugin-sql|tauri-build) = /.test(l)),
      depsBefore,
    );
    assert.match(toml, /rust-version = "1.77"/);
    assert.match(toml, /tauri = \{ version = "=?2/);
  });
});

for (const file of FILES) {
  test('--check fails when ' + file + ' differs', () => {
    withCopy((dir) => {
      assert.equal(run(dir, 'v0.4.0').status, 0);
      const target = path.join(dir, file);
      writeFileSync(target, readFileSync(target, 'utf8').replace('0.4.0', '0.4.1'));
      const result = run(dir, '--check', 'v0.4.0');
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp(file.replaceAll('.', '\\.')));
    });
  });
}

test('--check fails on an invalid tag', () => {
  withCopy((dir) => {
    assert.notEqual(run(dir, '--check', 'release-1').status, 0);
  });
});

test('write mode refuses an invalid tag and changes nothing', () => {
  withCopy((dir) => {
    const before = snapshot(dir);
    assert.notEqual(run(dir, 'v1.2').status, 0);
    assert.deepEqual(snapshot(dir), before);
  });
});

test('missing tag exits non-zero', () => {
  withCopy((dir) => {
    assert.notEqual(run(dir, '--check').status, 0);
  });
});

test('CRLF checkouts (Windows) sync all four files and keep CRLF line endings', () => {
  withCopy((dir) => {
    for (const file of FILES) {
      const p = path.join(dir, file);
      writeFileSync(p, readFileSync(p, 'utf8').replace(/\r?\n/g, '\r\n'));
    }
    const result = run(dir, '0.0.1');
    assert.equal(result.status, 0, result.stderr);
    for (const file of FILES) {
      const text = readFileSync(path.join(dir, file), 'utf8');
      assert.equal(text.replace(/\r\n/g, '').includes('\n'), false, file + ' keeps CRLF');
      assert.equal(text.replace(/\r\n/g, '').includes('\r'), false, file + ' keeps CRLF');
    }
    const toml = readFileSync(path.join(dir, 'apps/cardhub/native/src-tauri/Cargo.toml'), 'utf8');
    assert.match(toml, /^version = "0\.0\.1"\r$/m);
    assert.equal(run(dir, '--check', '0.0.1').status, 0);
  });
});
