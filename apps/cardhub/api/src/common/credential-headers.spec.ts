import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CREDENTIAL_HEADERS } from './credential-headers';

const repoRoot = path.resolve(__dirname, '../../../../..');
const caddyfile = readFileSync(path.join(repoRoot, 'deploy/edge/Caddyfile'), 'utf8');

/**
 * Request headers Caddy deletes from its logs and the API does not need to
 * list: Referer is not a credential, Caddy drops it so that a copied query
 * string cannot put redacted values back into the line.
 */
const CADDY_ONLY_REQUEST_HEADERS: readonly string[] = ['referer'];

function caddyDeletedRequestHeaders(): string[] {
  const start = caddyfile.search(/^\(cardhub_log_filter\) \{$/m);
  if (start < 0) throw new Error('(cardhub_log_filter) snippet not found in deploy/edge/Caddyfile');
  const rest = caddyfile.slice(start);
  const end = rest.search(/^\}$/m);
  const snippet = end < 0 ? rest : rest.slice(0, end);
  return Array.from(snippet.matchAll(/^\s*request>headers>(\S+) delete\s*$/gm), (match) =>
    (match[1] ?? '').toLowerCase(),
  );
}

describe('credential header list', () => {
  it('is the request headers the Caddy log filter deletes, except the Referer it also drops', () => {
    const deleted = caddyDeletedRequestHeaders();
    expect(deleted.length).toBeGreaterThan(0);
    for (const extra of CADDY_ONLY_REQUEST_HEADERS) {
      expect(deleted).toContain(extra);
      expect(CREDENTIAL_HEADERS).not.toContain(extra);
    }
    const fromCaddy = deleted.filter((name) => !CADDY_ONLY_REQUEST_HEADERS.includes(name)).sort();
    expect([...CREDENTIAL_HEADERS].sort()).toEqual(fromCaddy);
  });

  it('is lower-case and has no duplicates', () => {
    expect(CREDENTIAL_HEADERS.map((name) => name.toLowerCase())).toEqual([...CREDENTIAL_HEADERS]);
    expect(new Set(CREDENTIAL_HEADERS).size).toBe(CREDENTIAL_HEADERS.length);
  });
});
