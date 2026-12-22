import { describe, expect, it } from 'vitest';
import type { Dictionary } from './core';
import { adminDictionaries } from './admin';
import { enUS } from './en-us';
import { dictionaries, t } from './index';
import { zhCN } from './zh-cn';

/** English adds _one/_other plural keys that Chinese does not need. */
function baseKeys(dictionary: Dictionary): string[] {
  const keys = Object.keys(dictionary).map((key) =>
    key.replace(/_(?:zero|one|two|few|many|other)$/, ''),
  );
  return [...new Set(keys)].sort();
}

describe('dictionary split', () => {
  it('gives every admin key copy in both languages', () => {
    expect(baseKeys(adminDictionaries['en-US'])).toEqual(baseKeys(adminDictionaries['zh-CN']));
    expect(Object.keys(adminDictionaries['zh-CN']).length).toBeGreaterThan(0);
  });

  it('gives every shared key copy in both languages', () => {
    expect(baseKeys(enUS)).toEqual(baseKeys(zhCN));
  });

  it('keeps admin.* keys in the admin file, except admin.deleteReason.* that other pages use', () => {
    for (const dictionary of [adminDictionaries['zh-CN'], adminDictionaries['en-US']]) {
      const stray = Object.keys(dictionary).filter(
        (key) => !key.startsWith('admin.') || key.startsWith('admin.deleteReason.'),
      );
      expect(stray).toEqual([]);
    }
    for (const dictionary of [zhCN, enUS]) {
      const admin = Object.keys(dictionary).filter(
        (key) => key.startsWith('admin.') && !key.startsWith('admin.deleteReason.'),
      );
      expect(admin).toEqual([]);
      expect(Object.keys(dictionary).some((key) => key.startsWith('admin.deleteReason.'))).toBe(
        true,
      );
    }
  });

  it('registers everything synchronously in the full entry the miniapp, native, API and tests use', () => {
    expect(t('en-US', 'nav.home')).toBe('Home');
    expect(t('zh-CN', 'admin.users.title')).toBe('用户管理');
    expect(t('en-US', 'admin.users.title')).toBe('Users');
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const expected = { ...(locale === 'zh-CN' ? zhCN : enUS), ...adminDictionaries[locale] };
      expect(dictionaries[locale]).toEqual(expected);
    }
  });
});
