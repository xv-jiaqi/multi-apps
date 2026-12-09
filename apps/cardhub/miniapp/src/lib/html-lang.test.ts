// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { LocaleStore } from '@repo/stores';
import { bindHtmlLang } from './html-lang';

describe('bindHtmlLang (CH-251 AC 251-2)', () => {
  it('sets <html lang> to the current locale and follows later changes', () => {
    const locale = new LocaleStore(null);
    const root = document.createElement('html');
    bindHtmlLang({ locale, root });
    expect(root.lang).toBe('zh-CN');

    locale.setLocale('en-US');
    expect(root.lang).toBe('en-US');

    locale.setLocale('zh-CN');
    expect(root.lang).toBe('zh-CN');
  });

  it('stops following the locale once disposed', () => {
    const locale = new LocaleStore(null);
    const root = document.createElement('html');
    const dispose = bindHtmlLang({ locale, root });
    dispose();
    locale.setLocale('en-US');
    expect(root.lang).toBe('zh-CN');
  });
});
