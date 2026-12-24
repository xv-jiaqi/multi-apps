import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateResults, parseRuns } from './same-origin-verdict.mjs';

function ok(label, docId, batchId) {
  return {
    label,
    document: {
      url: 'https://web.test:19443/series/celestial-dawn',
      connectionId: docId,
      protocol: 'h2',
    },
    firstCardBatch: {
      url: 'https://web.test:19443/api/trpc/series.bySlug,cards.listBySeries',
      connectionId: batchId,
      connectionReused: true,
      protocol: 'h2',
    },
  };
}

function passing(runs = 3) {
  const results = [];
  for (let i = 1; i <= runs; i += 1) {
    results.push(ok('same-origin-' + i, 10 + i, 10 + i));
    results.push(ok('cross-origin-' + i, 20 + i, 30 + i));
  }
  return results;
}

test('normal: 3 same-origin runs share a connection, 3 control runs do not', () => {
  const v = evaluateResults(passing(), 3);
  assert.deepEqual(v.failures, []);
  assert.equal(v.ok, true);
});

test('zero records fails', () => {
  const v = evaluateResults([], 3);
  assert.equal(v.ok, false);
  assert.ok(
    v.failures.some((f) => f.includes('same-origin: 0 successful records, expected exactly 3')),
  );
  assert.ok(
    v.failures.some((f) => f.includes('cross-origin: 0 successful records, expected exactly 3')),
  );
});

test('zero records with expected runs 0 still fails', () => {
  assert.equal(evaluateResults([], 0).ok, false);
});

test('missing connectionId on both responses is not a match', () => {
  const results = passing();
  delete results[0].document.connectionId;
  delete results[0].firstCardBatch.connectionId;
  const v = evaluateResults(results, 3);
  assert.equal(v.ok, false);
  assert.ok(v.failures.some((f) => f.startsWith('same-origin-1 (invalid connectionId')));
});

test('missing connectionId on one response fails', () => {
  const results = passing();
  delete results[3].firstCardBatch.connectionId;
  const v = evaluateResults(results, 3);
  assert.equal(v.ok, false);
  assert.ok(v.failures.some((f) => f.startsWith('cross-origin-2 (invalid connectionId')));
});

for (const bad of ['7', 1.5, Number.NaN, Number.POSITIVE_INFINITY, null, -1]) {
  test('connectionId that is not a finite integer fails: ' + String(bad), () => {
    const results = passing();
    results[2].document.connectionId = bad;
    results[2].firstCardBatch.connectionId = bad;
    const v = evaluateResults(results, 3);
    assert.equal(v.ok, false);
    assert.ok(v.failures.some((f) => f.startsWith('same-origin-2 (invalid connectionId')));
  });
}

test('missing document object fails', () => {
  const results = passing();
  delete results[0].document;
  assert.equal(evaluateResults(results, 3).ok, false);
});

test('too few records fails', () => {
  const results = passing().filter((r) => r.label !== 'same-origin-3');
  const v = evaluateResults(results, 3);
  assert.equal(v.ok, false);
  assert.ok(v.failures.includes('same-origin-3 (no record)'));
});

test('too many records fails', () => {
  const results = [...passing(), ok('same-origin-4', 40, 40)];
  assert.equal(evaluateResults(results, 3).ok, false);
});

test('duplicate record fails', () => {
  const results = [...passing(), ok('cross-origin-1', 21, 31)];
  const v = evaluateResults(results, 3);
  assert.equal(v.ok, false);
  assert.ok(v.failures.some((f) => f.startsWith('cross-origin-1 (2 records')));
});

test('failed run is named and fails', () => {
  const results = passing();
  results[0] = {
    label: 'same-origin-1',
    error: 'TimeoutError: locator.waitFor',
    sameConnection: null,
  };
  const v = evaluateResults(results, 3);
  assert.equal(v.ok, false);
  assert.ok(v.failures.some((f) => f.startsWith('same-origin-1 (run failed: TimeoutError')));
});

test('same-origin mismatch and control match still fail', () => {
  const a = passing();
  a[0] = ok('same-origin-1', 1, 2);
  assert.equal(evaluateResults(a, 3).ok, false);
  const b = passing();
  b[1] = ok('cross-origin-1', 5, 5);
  assert.equal(evaluateResults(b, 3).ok, false);
});

test('record with unknown label fails', () => {
  assert.equal(evaluateResults([...passing(), ok('other-1', 1, 1)], 3).ok, false);
});

test('parseRuns', () => {
  assert.deepEqual(parseRuns(undefined), { ok: true, runs: 3 });
  assert.deepEqual(parseRuns('1'), { ok: true, runs: 1 });
  for (const bad of ['0', '-1', '1.5', 'abc', '', ' 3', '1e1', 'NaN']) {
    assert.equal(parseRuns(bad).ok, false, bad);
  }
});
