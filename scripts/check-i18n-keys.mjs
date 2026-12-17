#!/usr/bin/env node
/**
 * i18n key check: every translation key that the Cardhub web and miniapp code
 * uses must exist in both the zh-CN and en-US dictionaries.
 *
 * Dictionaries come from the @repo/shared export "dictionaries" (the full
 * entry, admin copy included), not from parsing a dictionary file, so the
 * check keeps working after the dictionaries are split into files (#358).
 *
 * How keys are found (TypeScript AST of apps/cardhub/{web,miniapp}/src and the
 * workspace packages they use, test files excluded):
 * - A call t(...) / tt(...): the key argument is the first argument, or the
 *   second when the first is the locale (t(locale, key)).
 * - The key expression is resolved to the string literals it can evaluate to:
 *   literals, conditionals, +, template literals, identifiers and properties
 *   (followed to their declarations, assignments and object-literal values),
 *   and element access on literal maps.
 * - Every other key-shaped string literal (a.b) in those sources counts as a
 *   used key when the dictionaries know it (or know it as a plural base). This
 *   covers keys kept in tables, constants and props.
 * - Plural: t(locale, key, { count }) looks up key_<category>, so a key
 *   counts as present when the key itself or one of its plural forms exists.
 *
 * Dynamic keys that cannot be resolved statically are listed in
 * DYNAMIC_KEY_PREFIXES below. Each entry names the template prefix and every
 * key that prefix can produce; those keys are checked like literal keys. A
 * dynamic expression whose prefix is not listed fails the check, so nothing is
 * skipped silently.
 */
import ts from 'typescript';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SOURCE_ROOTS = [
  'apps/cardhub/web/src',
  'apps/cardhub/miniapp/src',
  'packages/ui-web/src',
  'packages/ui-mini/src',
  'packages/stores/src',
  // Shared helpers that call t() themselves (printRunLabel, cardAttributeLabel).
  // packages/shared/src/i18n is the dictionary and the t() implementation; it is
  // not scanned (see EXCLUDED_DIRS).
  'packages/shared/src',
];

const EXCLUDED_DIRS = ['packages/shared/src/i18n'];

/**
 * Template keys whose interpolated part is not a literal union in the code.
 * keys lists every key the template can build. Keep it in step with the
 * values the interpolated expression can take (enum values, ids).
 */
export const DYNAMIC_KEY_PREFIXES = [
  // audit rows: row.action / row.targetType / row.targetLabel are strings from the API.
  {
    prefix: 'admin.audit.action.',
    keys: [
      'admin.audit.action.USER_BAN',
      'admin.audit.action.USER_UNBAN',
      'admin.audit.action.CONTENT_DELETE',
      'admin.audit.action.REPORT_RESOLVE',
    ],
  },
  {
    prefix: 'admin.audit.target.',
    keys: [
      'admin.audit.target.TOPIC',
      'admin.audit.target.REPLY',
      'admin.audit.target.COMMENT',
      'admin.audit.target.LISTING',
      'admin.audit.target.CARD',
      'admin.audit.target.SERIES',
      'admin.audit.target.REPORT',
    ],
  },
  // report.targetType.toLowerCase()
  {
    prefix: 'reports.target.',
    keys: [
      'reports.target.listing',
      'reports.target.topic',
      'reports.target.reply',
      'reports.target.comment',
    ],
  },
  // listing.condition / value: ListingCondition | null, narrowed by a truthy check the type does not show here.
  {
    prefix: 'trade.condition.',
    keys: [
      'trade.condition.NEAR_MINT',
      'trade.condition.LIGHTLY_PLAYED',
      'trade.condition.MODERATELY_PLAYED',
      'trade.condition.HEAVILY_PLAYED',
      'trade.condition.DAMAGED',
    ],
  },
  // listing.language / value: ListingLanguage | null.
  {
    prefix: 'trade.language.',
    keys: ['trade.language.ZH', 'trade.language.EN', 'trade.language.JA', 'trade.language.OTHER'],
  },
  // item.region: ReleaseRegionValue | null.
  { prefix: 'region.', keys: ['region.CN', 'region.JP', 'region.GLOBAL'] },
  // packages/shared/src/card-attribute-label.ts: card.attr.<attribute key>. The
  // attribute key comes from card data. The known attributes are listed in
  // KNOWN_CARD_ATTRIBUTE_KEYS; any other attribute is shown as written when it
  // has no label, so only the known ones must have a dictionary entry.
  {
    prefix: 'card.attr.',
    keys: ['card.attr.cost', 'card.attr.attack', 'card.attr.health', 'card.attr.type'],
  },
];

/**
 * Keys that a resolved expression could produce by its type but that the code
 * never passes at runtime. Each entry says why.
 */
export const UNREACHABLE_KEYS = [
  // admin/audit.tsx:366 sits in the targetType === 'REPORT' branch, where
  // targetLabel is the reported content's type (LISTING | TOPIC | REPLY |
  // COMMENT). USER is in TARGET_TYPES, but USER rows return earlier and show
  // the username, so admin.audit.target.USER is never looked up.
  'admin.audit.target.USER',
];

const PLURAL_SUFFIXES = ['zero', 'one', 'two', 'few', 'many', 'other'];
const KEY_SHAPE = /^[\w-]+(\.[\w-]+)+$/;
const isTestFile = (file) => /\.(test|spec)\.[jt]sx?$/.test(file);

function listFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      const relDir = path.relative(repoRoot, full);
      if (entry !== 'node_modules' && entry !== 'dist' && !EXCLUDED_DIRS.includes(relDir))
        listFiles(full, out);
    } else if (/\.[jt]sx?$/.test(entry) && !entry.endsWith('.d.ts') && !isTestFile(entry)) {
      out.push(full);
    }
  }
  return out;
}

export async function loadDictionaries(root = repoRoot) {
  const entry = path.join(root, 'packages/shared/dist/index.js');
  if (!existsSync(entry)) {
    throw new Error(
      'Missing ' + path.relative(root, entry) + '. Run: pnpm --filter @repo/shared build',
    );
  }
  const mod = await import(pathToFileURL(entry).href);
  const dictionaries = mod.dictionaries;
  if (!dictionaries || typeof dictionaries !== 'object') {
    throw new Error('@repo/shared does not export dictionaries');
  }
  return dictionaries;
}

const pluralCategories = new Map();
/** Plural categories the locale selects with Intl.PluralRules, the rule t() uses. */
function categoriesFor(locale) {
  if (!pluralCategories.has(locale)) {
    pluralCategories.set(locale, new Intl.PluralRules(locale).resolvedOptions().pluralCategories);
  }
  return pluralCategories.get(locale);
}

const isPluralBase = (dictionaries, key) =>
  Object.values(dictionaries).some((dictionary) =>
    PLURAL_SUFFIXES.some((s) => Object.hasOwn(dictionary, key + '_' + s)),
  );

/**
 * Missing forms of a used key in one locale, as dictionary keys.
 * - The key itself present: nothing missing (t() without a numeric count).
 * - A plural base (some dictionary has key_<category>): every category the
 *   locale needs must exist, because t() falls back from key_<category> to
 *   key_other and then to the key itself, which shows the raw key.
 * - Otherwise: the key is missing.
 */
function missingForms(dictionaries, locale, key) {
  const dictionary = dictionaries[locale];
  if (Object.hasOwn(dictionary, key)) return [];
  if (isPluralBase(dictionaries, key)) {
    return categoriesFor(locale)
      .filter((c) => !Object.hasOwn(dictionary, key + '_' + c))
      .map((c) => key + '_' + c);
  }
  return [key];
}

function resolver(checker) {
  const seen = new Set();

  const literalsOfType = (node) => {
    const type = checker.getTypeAtLocation(node);
    const parts = type.isUnion() ? type.types : [type];
    const values = [];
    for (const part of parts) {
      if (part.isStringLiteral()) values.push(part.value);
      else if (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void))
        continue;
      else return null;
    }
    return values.length > 0 ? values : null;
  };

  const symbolOf = (node) => {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol;
  };

  const callersOf = (name, sf) => {
    const calls = [];
    const visit = (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name)
        calls.push(n);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return calls;
  };

  const fromSymbol = (symbol) => {
    if (!symbol || seen.has(symbol)) return null;
    seen.add(symbol);
    const results = [];
    for (const decl of symbol.declarations ?? []) {
      if (
        (ts.isVariableDeclaration(decl) ||
          ts.isPropertyAssignment(decl) ||
          ts.isBindingElement(decl)) &&
        decl.initializer
      ) {
        const r = resolve(decl.initializer);
        // An unresolved template keeps its prefix, so DYNAMIC_KEY_PREFIXES can match it.
        if (r && r.unresolvedTemplate) return r;
        if (!Array.isArray(r)) return null;
        results.push(...r);
      } else if (ts.isParameter(decl)) {
        const fn = decl.parent;
        const index = fn.parameters.indexOf(decl);
        const name = fn.name && ts.isIdentifier(fn.name) ? fn.name : null;
        if (!name || index < 0) return null;
        const calls = callersOf(name.text, fn.getSourceFile());
        if (calls.length === 0) return null;
        for (const call of calls) {
          const arg = call.arguments[index];
          if (!arg) return null;
          const r = resolve(arg);
          if (!r) return null;
          results.push(...r);
        }
      } else {
        return null;
      }
    }
    return results.length > 0 ? results : null;
  };

  function resolve(node) {
    if (!node) return null;
    while (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node)
    )
      node = node.expression;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isConditionalExpression(node)) {
      const a = resolve(node.whenTrue);
      const b = resolve(node.whenFalse);
      return Array.isArray(a) && Array.isArray(b) ? [...a, ...b] : null;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const a = resolve(node.left);
      const b = resolve(node.right);
      return Array.isArray(a) && Array.isArray(b) ? a.flatMap((x) => b.map((y) => x + y)) : null;
    }
    if (ts.isTemplateExpression(node)) {
      let parts = [node.head.text];
      for (const span of node.templateSpans) {
        const vals = resolve(span.expression) ?? literalsOfType(span.expression);
        if (!Array.isArray(vals)) return { unresolvedTemplate: node };
        parts = parts.flatMap((p) => vals.map((v) => p + v));
        parts = parts.map((p) => p + span.literal.text);
      }
      return parts;
    }
    if (ts.isIdentifier(node)) {
      const fromType = literalsOfType(node);
      if (fromType) return fromType;
      const fromDecl = fromSymbol(symbolOf(node));
      if (fromDecl && fromDecl.unresolvedTemplate && ts.isVariableDeclaration(node.parent))
        return null;
      return fromDecl;
    }
    if (ts.isPropertyAccessExpression(node)) {
      const fromType = literalsOfType(node);
      if (fromType) return fromType;
      return fromSymbol(symbolOf(node.name));
    }
    if (ts.isElementAccessExpression(node)) {
      return literalsOfType(node);
    }
    return literalsOfType(node);
  }

  return { resolve };
}

const unwrap = (node) => {
  let n = node;
  while (
    n &&
    (ts.isParenthesizedExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isNonNullExpression(n))
  )
    n = n.expression;
  return n;
};

const isStringNode = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

function variableDeclarationOf(checker, id) {
  let symbol = checker.getSymbolAtLocation(id);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const direct = symbol?.declarations?.find((d) => ts.isVariableDeclaration(d));
  if (direct) return direct;
  // const [state, setState] = useState(...)
  const binding = symbol?.declarations?.find((d) => ts.isBindingElement(d));
  if (
    binding &&
    ts.isArrayBindingPattern(binding.parent) &&
    ts.isVariableDeclaration(binding.parent.parent)
  )
    return binding;
  return null;
}

function enclosingFunction(node) {
  let n = node.parent;
  while (n && !ts.isFunctionLike(n)) n = n.parent;
  return n ?? null;
}

function propertyValuesOfObject(checker, expr, propName, depth = 0) {
  if (depth > 4) return null;
  const e = unwrap(expr);
  if (ts.isIdentifier(e)) {
    const decl = variableDeclarationOf(checker, e);
    if (!decl?.initializer) return null;
    return propertyValuesOfObject(checker, decl.initializer, propName, depth + 1);
  }
  if (ts.isArrayLiteralExpression(e)) {
    const out = [];
    for (const el of e.elements) {
      const r = propertyValuesOfObject(checker, el, propName, depth + 1);
      if (r) out.push(...r);
    }
    return out.length ? out : null;
  }
  if (!ts.isObjectLiteralExpression(e)) return null;
  const out = [];
  for (const p of e.properties) {
    if (ts.isPropertyAssignment(p)) {
      const name = ts.isIdentifier(p.name) || isStringNode(p.name) ? p.name.text : null;
      const v = unwrap(p.initializer);
      if (name === propName && isStringNode(v)) out.push(v.text);
    }
  }
  return out.length ? out : null;
}

function mapValues(checker, expr, depth = 0) {
  if (depth > 4) return null;
  const e = unwrap(expr);
  if (ts.isIdentifier(e)) {
    const decl = variableDeclarationOf(checker, e);
    if (!decl?.initializer) return null;
    return mapValues(checker, decl.initializer, depth + 1);
  }
  if (!ts.isObjectLiteralExpression(e)) return null;
  const out = [];
  for (const p of e.properties) {
    if (!ts.isPropertyAssignment(p)) return null;
    const v = unwrap(p.initializer);
    if (isStringNode(v)) out.push(v.text);
    else if (ts.isObjectLiteralExpression(v)) {
      const inner = propertyValuesOfObject(checker, v, 'key');
      if (!inner) return null;
      out.push(...inner);
    } else return null;
  }
  return out.length ? out : null;
}

function functionDeclarationOf(checker, id) {
  let symbol = checker.getSymbolAtLocation(id);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return (
    symbol?.declarations?.find((d) => ts.isFunctionDeclaration(d) || ts.isVariableDeclaration(d)) ??
    null
  );
}

function gatherStrings(checker, expr, out, depth = 0) {
  if (depth > 5) return;
  const e = unwrap(expr);
  if (isStringNode(e)) {
    out.push(e.text);
    return;
  }
  if (ts.isConditionalExpression(e)) {
    gatherStrings(checker, e.whenTrue, out, depth + 1);
    gatherStrings(checker, e.whenFalse, out, depth + 1);
    return;
  }
  if (
    ts.isBinaryExpression(e) &&
    [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)
  ) {
    gatherStrings(checker, e.left, out, depth + 1);
    gatherStrings(checker, e.right, out, depth + 1);
    return;
  }
  if (ts.isCallExpression(e) && ts.isIdentifier(e.expression)) {
    const decl = functionDeclarationOf(checker, e.expression);
    const body =
      decl &&
      (ts.isFunctionDeclaration(decl)
        ? decl.body
        : decl.initializer &&
            (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
          ? decl.initializer.body
          : null);
    if (body) {
      const visit = (n) => {
        if (ts.isReturnStatement(n) && n.expression)
          gatherStrings(checker, n.expression, out, depth + 1);
        ts.forEachChild(n, visit);
      };
      visit(body);
    }
  }
}

function stateValues(checker, decl, isRef) {
  const sf = decl.getSourceFile();
  const out = [];
  const ownerDecl = ts.isBindingElement(decl) ? decl.parent.parent : decl;
  const initCall =
    ownerDecl && ts.isVariableDeclaration(ownerDecl) && ownerDecl.initializer
      ? unwrap(ownerDecl.initializer)
      : decl.initializer
        ? unwrap(decl.initializer)
        : null;
  const init = initCall;
  if (
    init &&
    ts.isCallExpression(init) &&
    init.arguments[0] &&
    isStringNode(unwrap(init.arguments[0]))
  ) {
    out.push(unwrap(init.arguments[0]).text);
  }
  let setter = null;
  const pattern = ts.isBindingElement(decl) ? decl.parent : null;
  if (
    !isRef &&
    pattern &&
    ts.isArrayBindingPattern(pattern) &&
    pattern.elements[1] &&
    ts.isBindingElement(pattern.elements[1])
  ) {
    setter = pattern.elements[1].name.getText(sf);
  }
  const name = ts.isIdentifier(decl.name) ? decl.name.text : null;
  const owner = ts.isBindingElement(decl) ? pattern.parent : decl;
  const collect = (n) => {
    if (isRef) {
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(n.left) &&
        n.left.name.text === 'current' &&
        ts.isIdentifier(n.left.expression) &&
        n.left.expression.text === name
      ) {
        gatherStrings(checker, n.right, out);
      }
    } else if (
      setter &&
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === setter &&
      n.arguments[0]
    ) {
      gatherStrings(checker, n.arguments[0], out);
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);
  return out.length ? out : null;
}

function resolveLoose(checker, keyArg) {
  const e = unwrap(keyArg);
  if (ts.isIdentifier(e)) {
    const decl = variableDeclarationOf(checker, e);
    if (decl) {
      if (ts.isBindingElement(decl)) return stateValues(checker, decl, false);
      const init = decl.initializer ? unwrap(decl.initializer) : null;
      if (
        init &&
        ts.isCallExpression(init) &&
        ts.isIdentifier(init.expression) &&
        init.expression.text === 'useRef'
      )
        return stateValues(checker, decl, true);
      if (init && isStringNode(init)) return [init.text];
      if (init && ts.isElementAccessExpression(init)) return mapValues(checker, init.expression);
      return null;
    }
    let symbol = checker.getSymbolAtLocation(e);
    const param = symbol?.declarations?.find((d) => ts.isParameter(d));
    if (param) {
      const fn = param.parent;
      const index = fn.parameters.indexOf(param);
      const fname =
        fn.name && ts.isIdentifier(fn.name)
          ? fn.name.text
          : fn.parent && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)
            ? fn.parent.name.text
            : null;
      if (!fname) return null;
      const out = [];
      const visit = (n) => {
        if (
          ts.isCallExpression(n) &&
          ts.isIdentifier(n.expression) &&
          n.expression.text === fname &&
          n.arguments[index]
        )
          gatherStrings(checker, n.arguments[index], out);
        ts.forEachChild(n, visit);
      };
      visit(fn.getSourceFile());
      return out.length ? out : null;
    }
    return null;
  }
  if (ts.isPropertyAccessExpression(e)) {
    if (e.name.text === 'current' && ts.isIdentifier(e.expression)) {
      const decl = variableDeclarationOf(checker, e.expression);
      if (decl) return stateValues(checker, decl, true);
    }
    const out = [];
    const visit = (n) => {
      if (ts.isObjectLiteralExpression(n)) {
        const vals = propertyValuesOfObject(checker, n, e.name.text);
        if (vals) out.push(...vals);
      }
      ts.forEachChild(n, visit);
    };
    visit(e.getSourceFile());
    return out.length ? [...new Set(out)] : null;
  }
  if (ts.isElementAccessExpression(e)) {
    return mapValues(checker, e.expression);
  }
  return null;
}

function isWrapperDefinition(checker, call, keyArg) {
  const e = unwrap(keyArg);
  if (!ts.isIdentifier(e)) return false;
  let symbol = checker.getSymbolAtLocation(e);
  const param = symbol?.declarations?.find((d) => ts.isParameter(d));
  if (!param) return false;
  return enclosingFunction(call) === param.parent;
}

const TRANSLATE_NAMES = /^(t|tt)$/;

function aliasedSymbol(checker, node) {
  let symbol = checker.getSymbolAtLocation(node);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return symbol;
}

/**
 * t / tt called directly, through a renamed import (import { t as tr }), or
 * through a namespace import (import * as i18n; i18n.t(...)).
 */
function isTranslateCallee(checker, callee) {
  if (ts.isIdentifier(callee)) {
    if (TRANSLATE_NAMES.test(callee.text)) return true;
    const symbol = aliasedSymbol(checker, callee);
    return Boolean(symbol && TRANSLATE_NAMES.test(symbol.getName()));
  }
  if (ts.isPropertyAccessExpression(callee) && TRANSLATE_NAMES.test(callee.name.text)) {
    const symbol = aliasedSymbol(checker, callee.expression);
    return Boolean(
      symbol && symbol.flags & (ts.SymbolFlags.NamespaceModule | ts.SymbolFlags.ValueModule),
    );
  }
  return false;
}

export function collectUsages(root = repoRoot) {
  const files = SOURCE_ROOTS.flatMap((r) => listFiles(path.join(root, r)));
  const options = {
    allowJs: true,
    jsx: ts.JsxEmit.ReactJSX,
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
    strict: false,
    noEmit: true,
  };
  const program = ts.createProgram(files, options);
  const checker = program.getTypeChecker();
  const usages = [];
  const dynamic = [];

  for (const file of files) {
    const sf = program.getSourceFile(file);
    if (!sf) continue;
    const { resolve } = resolver(checker);
    const rel = path.relative(root, file);
    const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
    const visit = (n) => {
      if (ts.isCallExpression(n) && isTranslateCallee(checker, n.expression)) {
        const args = n.arguments;
        const localeFirst =
          args.length > 1 &&
          (ts.isStringLiteral(args[0])
            ? /^(zh-CN|en-US)$/.test(args[0].text)
            : /locale/i.test(args[0].getText(sf)));
        const keyArg = localeFirst ? args[1] : args[0];
        if (keyArg) {
          if (isWrapperDefinition(checker, n, keyArg)) {
            ts.forEachChild(n, visit);
            return;
          }
          let r = resolve(keyArg);
          if (
            !Array.isArray(r) &&
            !(r && r.unresolvedTemplate) &&
            !ts.isTemplateExpression(keyArg)
          ) {
            const loose = resolveLoose(checker, keyArg);
            if (loose) r = loose;
          }
          if (Array.isArray(r)) {
            for (const key of r) usages.push({ key, file: rel, line: lineOf(n) });
          } else {
            const text = keyArg.getText(sf).replace(/\s+/g, ' ');
            const tpl =
              r && r.unresolvedTemplate
                ? r.unresolvedTemplate
                : ts.isTemplateExpression(keyArg)
                  ? keyArg
                  : null;
            dynamic.push({ prefix: tpl ? tpl.head.text : null, file: rel, line: lineOf(n), text });
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return { usages, dynamic, program };
}

/**
 * Keys looked up by helpers in packages/shared/src/i18n, which is not scanned
 * because it also holds the dictionaries. Each entry names the helper.
 */
export const I18N_HELPER_KEYS = [
  // appErrorMessage(): fallback sentence for an unknown app error code.
  'error.app.unknown',
  // appErrorMessage(): error.app.<code> for every APP_ERROR_CODES value. A code
  // without its own sentence falls back to error.app.unknown, so these are not
  // required (today error.app.INVALID_CREDENTIALS has no entry on purpose).
  // fieldErrorMessage(): error.app.UNKNOWN for an unmapped field code.
  'error.app.UNKNOWN',
];

export function checkI18nKeys({
  root = repoRoot,
  dictionaries,
  dynamicPrefixes = DYNAMIC_KEY_PREFIXES,
}) {
  const problems = [];
  const locales = ['zh-CN', 'en-US'];
  for (const locale of locales) {
    if (!dictionaries[locale] || Object.keys(dictionaries[locale]).length === 0) {
      problems.push('dictionary ' + locale + ' is missing or empty');
    }
  }
  if (problems.length > 0) return { problems, checked: 0 };

  const known = new Set([
    ...Object.keys(dictionaries['zh-CN']),
    ...Object.keys(dictionaries['en-US']),
  ]);
  const knownBase = (key) =>
    known.has(key) || PLURAL_SUFFIXES.some((s) => known.has(key + '_' + s));
  const { usages, dynamic, program } = collectUsages(root);

  const literalUsages = [];
  for (const sf of program.getSourceFiles()) {
    const rel = path.relative(root, sf.fileName);
    if (!SOURCE_ROOTS.some((r) => rel.startsWith(r + '/')) || isTestFile(rel)) continue;
    if (EXCLUDED_DIRS.some((d) => rel.startsWith(d + '/'))) continue;
    const visit = (n) => {
      if (
        (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) &&
        KEY_SHAPE.test(n.text) &&
        knownBase(n.text)
      ) {
        literalUsages.push({
          key: n.text,
          file: rel,
          line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
        });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  for (const d of dynamic) {
    const entry =
      d.prefix === null ? undefined : dynamicPrefixes.find((p) => p.prefix === d.prefix);
    if (!entry) {
      problems.push(
        d.file +
          ':' +
          d.line +
          ' dynamic key ' +
          d.text +
          ' cannot be resolved; add its prefix to DYNAMIC_KEY_PREFIXES in scripts/check-i18n-keys.mjs',
      );
      continue;
    }
    for (const key of entry.keys) usages.push({ key, file: d.file, line: d.line });
  }

  const helperUsages = I18N_HELPER_KEYS.map((key) => ({
    key,
    file: 'packages/shared/src/i18n',
    line: null,
  }));
  const all = [...usages, ...literalUsages, ...helperUsages].filter(
    (u) => !UNREACHABLE_KEYS.includes(u.key),
  );
  const reported = new Set();
  for (const u of all) {
    for (const locale of locales) {
      for (const missing of missingForms(dictionaries, locale, u.key)) {
        const id = missing + '|' + locale;
        if (reported.has(id)) continue;
        reported.add(id);
        problems.push(
          (u.line === null ? u.file : u.file + ':' + u.line) +
            " key '" +
            missing +
            "' is missing from the " +
            locale +
            ' dictionary',
        );
      }
    }
  }
  return { problems, checked: new Set(all.map((u) => u.key)).size };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dictionaries = await loadDictionaries();
  const { problems, checked } = checkI18nKeys({ dictionaries });
  if (problems.length > 0) {
    console.error('i18n key check failed (' + problems.length + '):');
    for (const p of problems) console.error('  ' + p);
    process.exit(1);
  }
  console.log(
    'i18n key check passed: ' + checked + ' keys used by web and miniapp exist in zh-CN and en-US',
  );
}
