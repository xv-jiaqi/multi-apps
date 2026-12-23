import { describe, expect, it } from 'vitest';
import { adminDictionaries } from './admin';
import { dictionaries, loadLocale, t } from './lazy';

// The web build's entry. Each test file gets fresh modules, so nothing from
// the full entry (./index.ts) is registered here.
describe('web i18n entry', () => {
  it('has the Chinese copy without loading anything', async () => {
    expect(t('zh-CN', 'nav.home')).toBe('首页');
    await expect(loadLocale('zh-CN')).resolves.toBeUndefined();
  });

  it('has English copy once loadLocale resolves, and loading again is harmless', async () => {
    expect(t('en-US', 'nav.home')).toBe('nav.home');
    await loadLocale('en-US');
    expect(t('en-US', 'nav.home')).toBe('Home');
    expect(t('en-US', 'admin.deleteReason.count', { n: 3 })).toBe('3/500');
    await Promise.all([loadLocale('en-US'), loadLocale('en-US')]);
    expect(t('en-US', 'nav.home')).toBe('Home');
  });

  it('leaves the admin copy to the admin route chunks', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const registered = Object.keys(adminDictionaries[locale]).filter(
        (key) => key in dictionaries[locale],
      );
      expect(registered).toEqual([]);
    }
  });
});
