import { describe, expect, it } from 'vitest';

describe('web barrel', () => {
  it('exports the same names as the full barrel, so web code type-checks against either', async () => {
    const [full, web] = await Promise.all([import('./index'), import('./web')]);
    expect(Object.keys(web).sort()).toEqual(Object.keys(full).sort());
  });
});
