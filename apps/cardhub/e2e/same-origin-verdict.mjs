/**
 * Verdict for the same-origin connection proof (same-origin-connection.mjs).
 * Pure: no processes, no browser, so it can be unit tested with node --test.
 */

/** PROOF_RUNS must be a positive integer; default 3 when unset. */
export function parseRuns(raw) {
  if (raw === undefined) return { ok: true, runs: 3 };
  if (!/^[1-9][0-9]*$/.test(raw)) {
    return {
      ok: false,
      reason: 'PROOF_RUNS must be a positive integer, got ' + JSON.stringify(raw),
    };
  }
  const runs = Number(raw);
  if (!Number.isSafeInteger(runs)) {
    return { ok: false, reason: 'PROOF_RUNS is too large: ' + JSON.stringify(raw) };
  }
  return { ok: true, runs };
}

function isValidConnectionId(id) {
  return typeof id === 'number' && Number.isSafeInteger(id) && id >= 0;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null;
}

/**
 * @param {unknown} results records from the runs
 * @param {number} expectedRuns runs per group
 * @returns {{ ok: boolean, lines: string[], failures: string[] }}
 */
export function evaluateResults(results, expectedRuns) {
  const lines = [];
  const failures = [];
  if (!Number.isSafeInteger(expectedRuns) || expectedRuns < 1) {
    failures.push(
      'expected runs per group must be a positive integer, got ' + String(expectedRuns),
    );
  }
  if (!Array.isArray(results)) {
    failures.push('results are not a list');
    return { ok: false, lines, failures };
  }

  const groups = [
    { name: 'same-origin', expectSame: true },
    { name: 'cross-origin', expectSame: false },
  ];
  const known = new Set();

  for (const group of groups) {
    for (const r of results) {
      if (!isRecord(r) || typeof r.label !== 'string') continue;
      if (!r.label.startsWith(group.name + '-')) continue;
      known.add(r);
      if (r.error !== undefined) {
        lines.push(r.label.padEnd(16) + ' RUN FAILED: ' + String(r.error));
      }
    }
    if (!Number.isSafeInteger(expectedRuns) || expectedRuns < 1) continue;

    let successful = 0;
    for (let i = 1; i <= expectedRuns; i += 1) {
      const label = group.name + '-' + i;
      const matching = results.filter((r) => isRecord(r) && r.label === label);
      if (matching.length === 0) {
        failures.push(label + ' (no record)');
        continue;
      }
      if (matching.length > 1) {
        failures.push(label + ' (' + matching.length + ' records, expected exactly 1)');
        continue;
      }
      const r = matching[0];
      if (r.error !== undefined) {
        failures.push(label + ' (run failed: ' + String(r.error) + ')');
        continue;
      }
      const doc = isRecord(r.document) ? r.document.connectionId : undefined;
      const batch = isRecord(r.firstCardBatch) ? r.firstCardBatch.connectionId : undefined;
      const bad = [];
      if (!isValidConnectionId(doc)) bad.push('document conn=' + JSON.stringify(doc));
      if (!isValidConnectionId(batch)) bad.push('first card batch conn=' + JSON.stringify(batch));
      const d = isRecord(r.document) ? r.document : {};
      const b = isRecord(r.firstCardBatch) ? r.firstCardBatch : {};
      const host = (url) => {
        try {
          return new URL(String(url)).host;
        } catch {
          return '?';
        }
      };
      const same = bad.length === 0 && doc === batch;
      lines.push(
        label.padEnd(16) +
          ' doc ' +
          host(d.url) +
          ' conn=' +
          doc +
          ' ' +
          d.protocol +
          ' | batch ' +
          host(b.url) +
          ' conn=' +
          batch +
          ' reused=' +
          b.connectionReused +
          ' ' +
          b.protocol +
          ' | same connection: ' +
          (bad.length ? 'UNKNOWN' : same ? 'YES' : 'NO'),
      );
      if (bad.length > 0) {
        failures.push(
          label +
            ' (invalid connectionId: ' +
            bad.join(', ') +
            '; must be a finite non-negative integer)',
        );
        continue;
      }
      successful += 1;
      if (group.expectSame && !same) {
        failures.push(
          label +
            ' (same-origin: document conn=' +
            doc +
            ', first card batch conn=' +
            batch +
            ', expected the same connection)',
        );
      }
      if (!group.expectSame && same) {
        failures.push(
          label +
            ' (control: document conn=' +
            doc +
            ', first card batch conn=' +
            batch +
            ', expected different connections)',
        );
      }
    }
    // Records of this group with a label outside <group>-1..expectedRuns.
    for (const r of results) {
      if (!isRecord(r) || typeof r.label !== 'string' || !r.label.startsWith(group.name + '-'))
        continue;
      const n = r.label.slice(group.name.length + 1);
      if (!/^[1-9][0-9]*$/.test(n) || Number(n) > expectedRuns) {
        failures.push(r.label + ' (unexpected label for ' + expectedRuns + ' runs per group)');
      }
    }
    if (successful !== expectedRuns) {
      failures.push(
        group.name + ': ' + successful + ' successful records, expected exactly ' + expectedRuns,
      );
    }
  }

  for (const r of results) {
    if (!known.has(r)) {
      const label = isRecord(r) ? String(r.label) : String(r);
      failures.push('unexpected record: ' + label);
    }
  }

  return { ok: failures.length === 0, lines, failures };
}
