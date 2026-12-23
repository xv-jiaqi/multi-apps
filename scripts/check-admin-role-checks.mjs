#!/usr/bin/env node
/**
 * Item 29 follow-up: admin rights must go through isActiveAdmin (role === 'admin'
 * AND bannedAt === null). A banned admin who logs in again used to pass inline
 * role checks (#306, #362). This check fails lint when apps/cardhub/api or apps/cardhub/web compares
 * a role with 'admin' directly, in any spelling, outside the explicit allowlist.
 *
 * Scope: only the spellings listed below are detected.
 *   - ===, ==, !==, != with the operands in either order, including parentheses,
 *     `as const`, non-null assertions, optional chaining and bracket access
 *   - destructured `role` (also renamed) and local aliases of a role value
 *   - switch (role) { case 'admin': } and switch ('admin') { case role: }
 *   - ['admin'].includes(role), [...].indexOf(role), new Set(['admin']).has(role),
 *     role.includes('admin') / startsWith / endsWith
 * Out of scope (not detected):
 *   - comparisons against a constant or enum, e.g. role === ROLE_ADMIN, role === Role.Admin
 *   - regular expressions, e.g. /^admin$/.test(role)
 *   - comparisons after toLowerCase() or a similar conversion
 *   - role filters inside a Prisma `where`
 * An allowlist entry may set `requiresSiblingCall`; then the comparison is only
 * allowed when the same function (or middleware callback) also calls that function
 * as a bare identifier, uses the result to decide a throw
 * (`if (!isActiveAdmin(ctx.user)) throw ...` or `if (isActiveAdmin(ctx.user)) ... else throw ...`),
 * places that check before any `return next(...)`, and does not put it inside a
 * branch whose condition is the literal `false` or `0`. Other dead code (constants,
 * `1 === 2`, early returns) is not detected.
 *
 *   node scripts/check-admin-role-checks.mjs            # scan apps/cardhub/api and apps/cardhub/web
 *   node scripts/check-admin-role-checks.mjs <dir>      # scan another root (tests)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_ROOTS = ['apps/cardhub/api', 'apps/cardhub/web', 'packages/stores'];
const ADMIN = 'admin';

/**
 * Explicit allowlist. Each entry names one file and the exact source text of one
 * node, plus why it does not grant admin rights to the requester. Entries that
 * match nothing fail the check, so the list cannot go stale.
 */
const API_ALLOWLIST = [
  {
    file: 'src/trpc/active-admin.ts',
    text: "user?.role === 'admin'",
    reason:
      'isActiveAdmin itself: the one place that combines the admin role with bannedAt === null.',
  },
  {
    file: 'src/modules/admin/governance.router.ts',
    text: "target.role === 'admin'",
    reason:
      'Checks the ban target, not the requester (admins cannot be banned). The requester is gated by adminProcedure, which calls isActiveAdmin.',
  },
  {
    file: 'src/trpc/trpc-base.ts',
    text: "ctx.user.role !== 'admin'",
    reason:
      'adminProcedure: only separates non-admins (FORBIDDEN) from admins. The next statement calls isActiveAdmin, so a banned admin is still rejected with USER_BANNED.',
    requiresSiblingCall: { name: 'isActiveAdmin', firstArgument: 'ctx.user' },
  },
];

/** Same idea for apps/cardhub/web: comparisons that read another user's role. */
const WEB_ALLOWLIST = [
  {
    file: 'src/pages/me.tsx',
    text: "me.data.role === 'admin'",
    reason:
      "Shows the role badge on the signed-in user's own profile. Display only, it grants no admin rights.",
  },
  {
    file: 'src/pages/admin/users.tsx',
    text: "user.role !== 'admin'",
    reason:
      'Checks the listed user, not the requester: admins cannot be banned. The page itself is behind AdminGate and the API adminProcedure.',
  },
  {
    file: 'src/pages/admin/users.tsx',
    text: "user.role === 'admin'",
    reason:
      'Shows the role badge of a listed user. Display only, it grants no admin rights.',
  },
];

/**
 * packages/stores: isAdmin itself compares the role, and isActiveAdmin
 * combines it with bannedAt === null.
 */
const STORES_ALLOWLIST = [
  {
    file: 'src/session-store.ts',
    text: "this.user?.role === 'admin'",
    reason:
      'SessionStore.isAdmin and isActiveAdmin themselves: the role comparison lives here, and callers that grant rights use isActiveAdmin.',
    count: 2,
  },
];

/**
 * Uses of session.isAdmin that stay on purpose. Each entry names one file and
 * the source text of one use. Entries that match nothing fail the check.
 */
const IS_ADMIN_USE_ALLOWLIST = [
  {
    file: 'apps/cardhub/web/src/components/admin/use-unsaved-changes.tsx',
    text: 'session.isAdmin',
    reason:
      'Only detects losing the admin role to skip the unsaved-changes prompt on the forced redirect. Admin pages are behind AdminGate, which uses isActiveAdmin.',
    count: 4,
  },
  {
    file: 'apps/cardhub/web/src/components/admin/use-unsaved-changes.test.tsx',
    text: 'session.isAdmin',
    reason: 'Test double of use-unsaved-changes that mirrors the hook.',
    count: 4,
  },
];

/** Exported for tests: the api entries, kept under the old name. */
export const ALLOWLIST = API_ALLOWLIST;


const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', 'generated', '.turbo']);
const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

function unwrap(node) {
  let current = node;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression?.(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression?.(current))
  ) {
    current = current.expression;
  }
  return current;
}

function stringValue(node) {
  const inner = unwrap(node);
  if (!inner) return undefined;
  if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) return inner.text;
  return undefined;
}

function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue;
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx|mts|cts)$/.test(entry) && !entry.endsWith('.d.ts')) out.push(full);
    }
  };
  walk(root);
  return out.sort();
}

function isRoleExpression(node, names) {
  const inner = unwrap(node);
  if (!inner) return false;
  if (ts.isIdentifier(inner)) return names.has(inner.text);
  if (ts.isPropertyAccessExpression(inner)) return inner.name.text === 'role';
  if (ts.isElementAccessExpression(inner)) return stringValue(inner.argumentExpression) === 'role';
  return false;
}

/**
 * Local names that hold a role value: `role`, destructured `role` (also renamed,
 * `const { role: r } = user`), and aliases such as `const r = user.role`.
 */
function collectRoleNames(sourceFile) {
  const names = new Set(['role']);
  const declarations = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) declarations.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  for (const node of declarations) {
    if (!ts.isObjectBindingPattern(node.name)) continue;
    for (const element of node.name.elements) {
      const source = element.propertyName ?? element.name;
      if (ts.isIdentifier(source) && source.text === 'role' && ts.isIdentifier(element.name)) {
        names.add(element.name.text);
      }
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const node of declarations) {
      if (!node.initializer || !ts.isIdentifier(node.name)) continue;
      if (isRoleExpression(node.initializer, names) && !names.has(node.name.text)) {
        names.add(node.name.text);
        changed = true;
      }
    }
  }
  return names;
}

function containsAdmin(expr) {
  const inner = unwrap(expr);
  return ts.isArrayLiteralExpression(inner) && inner.elements.some((e) => stringValue(e) === ADMIN);
}

function isAdminSet(expr) {
  const inner = unwrap(expr);
  return (
    ts.isNewExpression(inner) &&
    ts.isIdentifier(inner.expression) &&
    inner.expression.text === 'Set' &&
    inner.arguments?.length === 1 &&
    containsAdmin(inner.arguments[0])
  );
}

function propertyName(call) {
  const callee = unwrap(call.expression);
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  if (ts.isElementAccessExpression(callee)) return stringValue(callee.argumentExpression);
  return undefined;
}

function callReceiver(call) {
  const callee = unwrap(call.expression);
  if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
    return callee.expression;
  }
  return undefined;
}

/** Short description when `node` compares a role with 'admin', else undefined. */
function describeViolation(node, names) {
  if (ts.isBinaryExpression(node) && EQUALITY.has(node.operatorToken.kind)) {
    const hit =
      (isRoleExpression(node.left, names) && stringValue(node.right) === ADMIN) ||
      (stringValue(node.left) === ADMIN && isRoleExpression(node.right, names));
    if (hit) return 'compares a role with "admin"';
  }
  if (ts.isCaseClause(node) && stringValue(node.expression) === ADMIN) {
    const statement = node.parent?.parent;
    if (
      statement &&
      ts.isSwitchStatement(statement) &&
      isRoleExpression(statement.expression, names)
    ) {
      return 'switches on a role with case "admin"';
    }
  }
  if (ts.isSwitchStatement(node) && stringValue(node.expression) === ADMIN) {
    for (const clause of node.caseBlock.clauses) {
      if (ts.isCaseClause(clause) && isRoleExpression(clause.expression, names)) {
        return 'switches on "admin" with case <role>';
      }
    }
  }
  if (ts.isCallExpression(node)) {
    const method = propertyName(node);
    const receiver = callReceiver(node);
    const arg = node.arguments[0];
    if (receiver && arg) {
      if (
        (method === 'includes' || method === 'indexOf') &&
        containsAdmin(receiver) &&
        isRoleExpression(arg, names)
      ) {
        return 'looks up a role in a list containing "admin"';
      }
      if (method === 'has' && isAdminSet(receiver) && isRoleExpression(arg, names)) {
        return 'looks up a role in a Set containing "admin"';
      }
      if (
        (method === 'includes' || method === 'startsWith' || method === 'endsWith') &&
        isRoleExpression(receiver, names) &&
        stringValue(arg) === ADMIN
      ) {
        return 'compares a role with "admin"';
      }
    }
  }
  return undefined;
}

function normalize(text) {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Uses of the isAdmin session getter: session.isAdmin, session['isAdmin'],
 * const { isAdmin } = session. It ignores bannedAt, so code that decides admin
 * rights or admin-only display from it lets a banned admin through.
 */
export function findIsAdminUses(fileName, sourceText) {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, kind);
  const found = [];
  const add = (node) => {
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    found.push({
      line: line + 1,
      column: character + 1,
      text: normalize(node.getText(sourceFile)),
      description: 'reads session.isAdmin, which ignores bannedAt',
      start: node.getStart(sourceFile),
      kind: 'isAdmin',
    });
  };
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'isAdmin') add(node);
    else if (ts.isElementAccessExpression(node) && stringValue(node.argumentExpression) === 'isAdmin') add(node);
    else if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
      const fromSession = /(^|\.)session$/.test(normalize(node.initializer.getText(sourceFile)));
      if (fromSession) {
        for (const element of node.name.elements) {
          const source = element.propertyName ?? element.name;
          if (ts.isIdentifier(source) && source.text === 'isAdmin') add(element);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** Scans one source text. Returns violations with 1-based line and column. */
export function findRoleChecks(fileName, sourceText) {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, kind);
  const names = collectRoleNames(sourceFile);
  const found = [];
  const visit = (node) => {
    const description = describeViolation(node, names);
    if (description) {
      const { line, character } = sourceFile.getLineAndCharacterOfPosition(
        node.getStart(sourceFile),
      );
      found.push({
        line: line + 1,
        column: character + 1,
        text: normalize(node.getText(sourceFile)),
        description,
        start: node.getStart(sourceFile),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function isFunctionLike(node) {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

function isNeverExecutedBranch(statement, parent) {
  if (!ts.isIfStatement(parent)) return false;
  const condition = unwrap(parent.expression);
  const falsy =
    condition.kind === ts.SyntaxKind.FalseKeyword ||
    (ts.isNumericLiteral(condition) && Number(condition.text) === 0);
  return falsy && statement === parent.thenStatement;
}

/** True when node sits inside an if (false) / if (0) then-branch within fn. */
function inDeadBranch(node, fn) {
  let current = node;
  while (current && current !== fn) {
    if (current.parent && isNeverExecutedBranch(current, current.parent)) return true;
    current = current.parent;
  }
  return false;
}

function containsThrow(node) {
  if (!node) return false;
  if (ts.isThrowStatement(node)) return true;
  let found = false;
  ts.forEachChild(node, (child) => {
    if (!found && !isFunctionLike(child) && containsThrow(child)) found = true;
  });
  return found;
}

function isNextCall(node) {
  const callee = ts.isCallExpression(node) ? unwrap(node.expression) : undefined;
  return Boolean(callee && ts.isIdentifier(callee) && callee.text === 'next');
}

/** Earliest position of a next(...) call in fn, ignoring nested functions. */
function firstNextPosition(fn) {
  let first = Infinity;
  const visit = (node) => {
    if (node !== fn && isFunctionLike(node)) return;
    if (isNextCall(node)) first = Math.min(first, node.getStart());
    ts.forEachChild(node, visit);
  };
  visit(fn);
  return first;
}

/**
 * True when the function enclosing the comparison has an if whose condition is
 * the bare call required.name(firstArgument) (optionally negated) and whose
 * failing branch throws, located before any next() call and not in a dead branch.
 */
function hasSiblingCall(sourceFile, hit, required) {
  const node = findNodeAt(sourceFile, hit.start, hit.text);
  let fn = node ? node.parent : undefined;
  while (fn && !isFunctionLike(fn)) fn = fn.parent;
  if (!fn) return false;
  const nextAt = firstNextPosition(fn);
  let found = false;
  const visit = (current) => {
    if (found) return;
    if (current !== fn && isFunctionLike(current)) return;
    if (ts.isIfStatement(current)) {
      let condition = unwrap(current.expression);
      let negated = false;
      if (
        ts.isPrefixUnaryExpression(condition) &&
        condition.operator === ts.SyntaxKind.ExclamationToken
      ) {
        negated = true;
        condition = unwrap(condition.operand);
      }
      if (ts.isCallExpression(condition)) {
        const callee = unwrap(condition.expression);
        const arg = condition.arguments[0];
        const nameMatches = ts.isIdentifier(callee) && callee.text === required.name;
        const argMatches =
          !required.firstArgument ||
          (arg && normalize(arg.getText(sourceFile)) === required.firstArgument);
        const failBranch = negated ? current.thenStatement : current.elseStatement;
        if (
          nameMatches &&
          argMatches &&
          containsThrow(failBranch) &&
          current.getStart(sourceFile) < nextAt &&
          !inDeadBranch(current, fn)
        ) {
          found = true;
          return;
        }
      }
    }
    ts.forEachChild(current, visit);
  };
  visit(fn);
  return found;
}

function findNodeAt(sourceFile, start, text) {
  let result;
  const visit = (node) => {
    if (result) return;
    if (node.getStart(sourceFile) === start && normalize(node.getText(sourceFile)) === text) {
      result = node;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return result;
}

/** Drops internal fields so a violation is plain data (file, line, column, text, description). */
function plain(relative, hit, description = hit.description) {
  return { file: relative, line: hit.line, column: hit.column, text: hit.text, description, kind: hit.kind ?? 'role' };
}

export function checkRoot(root, allowlist = ALLOWLIST, { isAdminUses = false, prefix = '' } = {}) {
  const violations = [];
  const used = new Set();
  for (const file of listFiles(root)) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    const sourceText = readFileSync(file, 'utf8');
    const hits = [...findRoleChecks(file, sourceText), ...(isAdminUses ? findIsAdminUses(file, sourceText) : [])];
    const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
    // An entry covers at most `count` (default 1) matching nodes in its file, so a
    // second copy of the same comparison in that file is still reported.
    const budget = new Map();
    for (const hit of hits) {
      const index = allowlist.findIndex(
        (entry) => entry.file === relative && entry.text === hit.text,
      );
      if (index >= 0) {
        used.add(index);
        const left = budget.has(index) ? budget.get(index) : (allowlist[index].count ?? 1);
        if (left > 0) {
          budget.set(index, left - 1);
          const required = allowlist[index].requiresSiblingCall;
          if (!required || hasSiblingCall(sourceFile, hit, required)) {
            continue;
          }
          const call = required.firstArgument
            ? required.name + '(' + required.firstArgument + ')'
            : required.name + '()';
          violations.push(
            plain(
              relative,
              hit,
              hit.description +
                '; allowlisted only if the same function checks ' +
                call +
                ' before calling next(), with the result deciding a throw, outside if (false), which is missing here, so a banned admin would pass this check',
            ),
          );
          continue;
        }
      }
      violations.push(plain(relative, hit));
    }
  }
  const staleAllowlist = allowlist.filter((_, index) => !used.has(index));
  return { violations, staleAllowlist };
}

function report(prefix, result, hint) {
  for (const v of result.violations) {
    console.error(
      prefix +
        v.file +
        ':' +
        v.line +
        ':' +
        v.column +
        ': direct admin role check `' +
        v.text +
        '` (' +
        v.description +
        '). ' +
        hint,
    );
  }
  for (const entry of result.staleAllowlist) {
    console.error(
      prefix +
        'allowlist entry no longer matches anything: ' +
        entry.file +
        ' `' +
        entry.text +
        '`. Remove or update it in scripts/check-admin-role-checks.mjs.',
    );
  }
  return result.violations.length + result.staleAllowlist.length;
}

function exists(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Which allowlist a directory argument gets. A stores root has
 * src/session-store.ts, an api root has src/trpc/active-admin.ts, a web root
 * has src/components/site-header.tsx or is named web.
 */
function kindOfRoot(root) {
  if (exists(path.join(root, 'src/session-store.ts'))) return 'stores';
  if (exists(path.join(root, 'src/trpc/active-admin.ts'))) return 'api';
  if (exists(path.join(root, 'src/components/site-header.tsx')) || path.basename(root) === 'web') {
    return 'web';
  }
  return 'api';
}

function main() {
  const targets = process.argv[2]
    ? (() => {
        const root = path.resolve(process.argv[2]);
        const kind = kindOfRoot(root);
        const allowlist = kind === 'web' ? WEB_ALLOWLIST : kind === 'stores' ? STORES_ALLOWLIST : API_ALLOWLIST;
        return [{ label: '', kind, root, allowlist }];
      })()
    : DEFAULT_ROOTS.map((label) => {
        const kind = label === 'apps/cardhub/web' ? 'web' : label === 'packages/stores' ? 'stores' : 'api';
        const allowlist = kind === 'web' ? WEB_ALLOWLIST : kind === 'stores' ? STORES_ALLOWLIST : API_ALLOWLIST;
        return { label, kind, root: path.join(repoRoot, label), allowlist };
      });
  let failures = 0;
  let allowed = 0;
  const isAdminUsed = new Set();
  for (const target of targets) {
    const allowlist = target.allowlist;
    const prefix = target.label ? target.label + '/' : '';
    const result = checkRoot(target.root, allowlist, {
      isAdminUses: target.kind !== 'api',
      prefix,
    });
    // session.isAdmin uses are matched against one allowlist keyed by repo-relative path.
    const kept = [];
    const budget = new Map();
    for (const v of result.violations) {
      if (v.kind !== 'isAdmin') {
        kept.push(v);
        continue;
      }
      const key = prefix + v.file;
      const index = IS_ADMIN_USE_ALLOWLIST.findIndex(
        (entry) =>
          (entry.file === key || (!prefix && entry.file.endsWith('/' + key))) && entry.text === v.text,
      );
      if (index < 0) {
        kept.push(v);
        continue;
      }
      isAdminUsed.add(index);
      const left = budget.has(index) ? budget.get(index) : (IS_ADMIN_USE_ALLOWLIST[index].count ?? 1);
      if (left > 0) budget.set(index, left - 1);
      else kept.push(v);
    }
    result.violations = kept;
    const hint =
      target.kind === 'api'
        ? 'Use isActiveAdmin(user) from src/trpc/active-admin.ts, which also rejects banned admins.'
        : 'For the signed-in user, use session.isActiveAdmin, which also rejects banned admins.';
    failures += report(prefix, result, hint);
    allowed += allowlist.length;
  }
  if (!process.argv[2]) {
    IS_ADMIN_USE_ALLOWLIST.forEach((entry, index) => {
      if (!isAdminUsed.has(index)) {
        failures += 1;
        console.error(
          'allowlist entry no longer matches anything: ' + entry.file + ' `' + entry.text + '`. Remove or update it in scripts/check-admin-role-checks.mjs.',
        );
      }
    });
  }
  if (failures) {
    console.error('admin role check: ' + failures + ' problem(s).');
    process.exit(1);
  }
  console.log('admin role check: ok (' + allowed + ' allowlisted checks).');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
