// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const doc = new DOMParser().parseFromString(
  readFileSync(path.join(import.meta.dirname, 'index.html'), 'utf8'),
  'text/html',
);

/** CH-251 AC 251-2: axe html-has-lang and meta-viewport must report 0 on every H5 page. */
describe('H5 index.html', () => {
  it('declares a page language, zh-CN until the app applies the stored locale', () => {
    expect(doc.documentElement.getAttribute('lang')).toBe('zh-CN');
  });

  it('has exactly one viewport meta that lets users zoom', () => {
    const metas = doc.querySelectorAll('meta[name="viewport"]');
    expect(metas).toHaveLength(1);
    const content = metas[0]?.getAttribute('content') ?? '';
    expect(content).toBe('width=device-width, initial-scale=1');
    expect(content).not.toMatch(/user-scalable|maximum-scale|minimum-scale/);
  });
});
