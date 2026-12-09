import { reaction } from 'mobx';
import type { LocaleStore } from '@repo/stores';

/**
 * Keep `<html lang>` on the current locale (CH-251 AC 251-2). H5 only: the
 * mini program runtimes have no real `<html>`. `index.html` ships
 * `lang="zh-CN"` (the default locale) so the first paint is already tagged;
 * this applies the stored locale and follows later changes.
 */
export function bindHtmlLang({
  locale,
  root,
}: {
  locale: Pick<LocaleStore, 'locale'>;
  root: { lang: string };
}): () => void {
  return reaction(
    () => locale.locale,
    (value) => {
      root.lang = value;
    },
    { fireImmediately: true },
  );
}
