// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { dictionaries } from '@repo/shared';
import { newsAdminCopy } from '@repo/shared/i18n-news-admin';

// The web build registers admin copy only from the admin route chunks
// (lib/admin-i18n.ts via AdminGate). These checks read the source import graph
// so a key that would render as raw text fails here, not in a reader's browser.

type AdminCopy = Record<string, Record<string, string>>;

/**
 * #358 adds the admin copy split and this subpath. Until it is merged, the
 * subpath does not exist, so load it only when the package exports it. The
 * specifier is computed so the bundler does not resolve it ahead of time.
 */
async function loadAdminDictionaries(): Promise<AdminCopy> {
  const spec = '@repo/shared/i18n-' + 'admin';
  const mod: unknown = await import(/* @vite-ignore */ spec).catch(() => null);
  if (mod === null || typeof mod !== 'object' || !('adminDictionaries' in mod)) {
    return { 'zh-CN': {}, 'en-US': {} };
  }
  const value: unknown = mod.adminDictionaries;
  if (!isAdminCopy(value)) {
    throw new Error('adminDictionaries has an unexpected shape');
  }
  return value;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((entry) => typeof entry === 'string')
  );
}

function isAdminCopy(value: unknown): value is AdminCopy {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((entry) => isStringRecord(entry))
  );
}

const adminDictionaries = await loadAdminDictionaries();

const SRC = path.resolve(__dirname);
const ADMIN_PAGES = path.join(SRC, 'pages', 'admin');
const ADMIN_I18N = path.join(SRC, 'lib', 'admin-i18n.ts');
// The draft preview on the public /news/:slug page shows admin.action.edit.
// That page's lazy chunk registers the news admin copy, which carries this key.
const NEWS_ADMIN_I18N = path.join(SRC, 'lib', 'news-admin-copy.ts');
const KEY_LITERAL = /['"](admin\.[A-Za-z0-9_.]*[A-Za-z0-9_])['"]/g;
const IMPORT = /(?:from\s+|import\s*\(\s*|import\s+)['"]((?:\.{1,2}|@)\/[^'"]+)['"]/g;
const DYNAMIC_IMPORT = /import\s*\(\s*['"]((?:\.{1,2}|@)\/[^'"]+)['"]/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) && !/\.(?:test|spec)\.tsx?$/.test(name) ? [full] : [];
  });
}

function resolveImport(from: string, specifier: string): string | null {
  const base = specifier.startsWith('@/')
    ? path.join(SRC, specifier.slice(2))
    : path.resolve(path.dirname(from), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ];
  return candidates.find((file) => existsSync(file) && statSync(file).isFile()) ?? null;
}

function importsOf(file: string, pattern: RegExp): string[] {
  const source = readFileSync(file, 'utf8');
  return [...source.matchAll(pattern)]
    .map((match) => resolveImport(file, match[1] ?? ''))
    .filter((target): target is string => target !== null);
}

function reachable(roots: readonly string[], follow: (target: string) => boolean): Set<string> {
  const seen = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const file = stack.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    stack.push(...importsOf(file, IMPORT).filter(follow));
  }
  return seen;
}

function adminKeysIn(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  return [...source.matchAll(KEY_LITERAL)].map((match) => match[1] ?? '');
}

/** t() also finds `key_other` when it is called with a numeric count. */
function hasCopy(dictionary: Record<string, string>, key: string): boolean {
  return key in dictionary || `${key}_other` in dictionary;
}

const isAdminPage = (file: string) => file.startsWith(`${ADMIN_PAGES}${path.sep}`);

describe('admin copy split', () => {
  it('has Chinese and English copy for every admin.* key the web app uses', () => {
    const missing = sourceFiles(SRC).flatMap((file) =>
      adminKeysIn(file)
        .filter(
          (key) => !hasCopy(dictionaries['zh-CN'], key) || !hasCopy(dictionaries['en-US'], key),
        )
        .map((key) => `${path.relative(SRC, file)}: ${key}`),
    );
    expect(missing).toEqual([]);
  });

  it('keeps admin-only keys out of every module a non-admin page can load', () => {
    const outsideAdmin = reachable([path.join(SRC, 'main.tsx')], (target) => !isAdminPage(target));
    expect(outsideAdmin.has(path.join(SRC, 'pages', 'search.tsx'))).toBe(true);
    // A module may use an admin-only key outside admin pages only if that
    // module itself imports the news admin copy registrar (or is it), so the
    // copy is registered whenever the module runs, and that copy has the key
    // in both languages.
    const registersNewsCopy = (file: string) =>
      file === NEWS_ADMIN_I18N || importsOf(file, IMPORT).includes(NEWS_ADMIN_I18N);
    const adminOnly = [...outsideAdmin].flatMap((file) =>
      adminKeysIn(file)
        .filter(
          (key) =>
            hasCopy(adminDictionaries['zh-CN'] ?? {}, key) ||
            hasCopy(adminDictionaries['en-US'] ?? {}, key),
        )
        .filter(
          (key) =>
            !(
              registersNewsCopy(file) &&
              hasCopy(newsAdminCopy['zh-CN'] ?? {}, key) &&
              hasCopy(newsAdminCopy['en-US'] ?? {}, key)
            ),
        )
        .map((key) => `${path.relative(SRC, file)}: ${key}`),
    );
    expect(adminOnly).toEqual([]);
  });

  it.skipIf(!existsSync(ADMIN_I18N))(
    'registers the admin copy from every admin page the router loads',
    () => {
      const pages = importsOf(path.join(SRC, 'app.tsx'), DYNAMIC_IMPORT).filter(isAdminPage);
      expect(pages.length).toBeGreaterThan(0);
      const unregistered = pages
        .filter((page) => !reachable([page], () => true).has(ADMIN_I18N))
        .map((page) => path.relative(SRC, page));
      expect(unregistered).toEqual([]);
    },
  );
});
