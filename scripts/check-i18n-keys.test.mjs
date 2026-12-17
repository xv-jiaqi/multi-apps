// Behaviour tests for scripts/check-i18n-keys.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkI18nKeys, loadDictionaries } from './check-i18n-keys.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, 'check-i18n-keys.mjs');
const repoRoot = path.resolve(here, '..');

const clone = (dictionaries) => ({
  'zh-CN': { ...dictionaries['zh-CN'] },
  'en-US': { ...dictionaries['en-US'] },
});

// A key the trade publish page uses (main has trade.publish.cardChange).
const USED_KEY = 'trade.publish.cardChange';

test('passes when every used key is in both dictionaries', async () => {
  const dictionaries = await loadDictionaries();
  const { problems, checked } = checkI18nKeys({ dictionaries });
  assert.deepEqual(problems, []);
  assert.ok(checked > 100, 'expected the scan to find the keys in use, got ' + checked);
});

test('fails when a used key is missing from zh-CN', async () => {
  const dictionaries = clone(await loadDictionaries());
  assert.ok(USED_KEY in dictionaries['zh-CN']);
  delete dictionaries['zh-CN'][USED_KEY];
  const { problems } = checkI18nKeys({ dictionaries });
  assert.ok(
    problems.some((p) => p.includes("'" + USED_KEY + "'") && p.includes('zh-CN')),
    problems.join('\n'),
  );
  assert.ok(!problems.some((p) => p.includes('en-US')), problems.join('\n'));
});

test('fails when a used key is missing from en-US', async () => {
  const dictionaries = clone(await loadDictionaries());
  assert.ok(USED_KEY in dictionaries['en-US']);
  delete dictionaries['en-US'][USED_KEY];
  const { problems } = checkI18nKeys({ dictionaries });
  assert.ok(
    problems.some((p) => p.includes("'" + USED_KEY + "'") && p.includes('en-US')),
    problems.join('\n'),
  );
  assert.ok(!problems.some((p) => p.includes('zh-CN')), problems.join('\n'));
});

test('fails when a key is missing that is only reached through a dynamic prefix', async () => {
  const dictionaries = clone(await loadDictionaries());
  delete dictionaries['en-US']['trade.condition.DAMAGED'];
  const { problems } = checkI18nKeys({ dictionaries });
  assert.ok(
    problems.some((p) => p.includes("'trade.condition.DAMAGED'") && p.includes('en-US')),
    problems.join('\n'),
  );
});

test('fails when a key kept in a lookup table is missing', async () => {
  const dictionaries = clone(await loadDictionaries());
  delete dictionaries['zh-CN']['tab.forum'];
  const { problems } = checkI18nKeys({ dictionaries });
  assert.ok(
    problems.some((p) => p.includes("'tab.forum'") && p.includes('zh-CN')),
    problems.join('\n'),
  );
});

// The compiled dictionary files: one index.js on main, zh-cn.js / en-us.js /
// admin.js after the dictionary split (#358). Delete the key wherever it is
// compiled, so the test does not depend on the file layout.
function compiledDictionaryFiles() {
  const dir = path.join(repoRoot, 'packages/shared/dist/i18n');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join(dir, f));
}

test('the command exits 0 on the repository and 1 when a used key is deleted', () => {
  const ok = spawnSync(process.execPath, [script], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /i18n key check passed/);

  const pattern = new RegExp("^(\\s*)'" + USED_KEY.replace(/\./g, '\\.') + "':.*\\n", 'gm');
  const originals = new Map();
  try {
    for (const file of compiledDictionaryFiles()) {
      const original = readFileSync(file, 'utf8');
      const mutated = original.replace(pattern, '');
      if (mutated === original) continue;
      originals.set(file, original);
      writeFileSync(file, mutated);
    }
    assert.ok(originals.size > 0, 'expected to remove ' + USED_KEY);
    const bad = spawnSync(process.execPath, [script], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    assert.match(bad.stderr, /i18n key check failed/);
    assert.match(bad.stderr, new RegExp(USED_KEY.replace(/\./g, '\\.')));
  } finally {
    for (const [file, original] of originals) writeFileSync(file, original);
  }
  const restored = spawnSync(process.execPath, [script], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(restored.status, 0, restored.stdout + restored.stderr);
});
