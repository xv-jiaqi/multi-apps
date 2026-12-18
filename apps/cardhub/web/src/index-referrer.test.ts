import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * CH-310 review item 4: the no-referrer policy must be in the document before
 * any external resource, so first-screen requests from /reset-password?token=…
 * and /verify-email?token=… send no Referer.
 */
function checkReferrerMetaFirst(html: string) {
  const meta = html.search(/<meta\s+name="referrer"\s+content="no-referrer"\s*\/?>/);
  const external = html.search(/<(?:link|script|img|iframe)\b[^>]*(?:href|src)="(?!data:)/);
  return { meta, external };
}

describe('index.html referrer policy', () => {
  it('declares no-referrer before every external resource reference', () => {
    const html = readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
    const { meta, external } = checkReferrerMetaFirst(html);
    expect(meta).toBeGreaterThanOrEqual(0);
    expect(external).toBeGreaterThanOrEqual(0);
    expect(meta).toBeLessThan(external);
  });
});
