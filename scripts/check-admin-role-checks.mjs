#!/usr/bin/env node
/**
 * Item 29 follow-up: admin rights must go through isActiveAdmin (role === 'admin'
 * AND bannedAt === null). A banned admin who logs in again used to pass inline
 * role checks (#306, #362). This check fails lint when apps/cardhub/api compares
 * a role with 'admin' directly, in any spelling, outside the explicit allowlist.
 *
 *   node scripts/check-admin-role-checks.mjs            # scan apps/cardhub/api
 *   node scripts/check-admin-role-checks.mjs <dir>      # scan another root (tests)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_ROOT = path.join(repoRoot, 'apps/cardhub/api');
const ADMIN = 'admin';

/**
 * Explicit allowlist. Each entry names one file and the exact source text of one
 * node, plus why it does not grant admin rights to the requester. Entries that
 * match nothing fail the check, so the list cannot go stale.
 */
export const ALLOWLIST = [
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
  },
];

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
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

export function checkRoot(root, allowlist = ALLOWLIST) {
  const violations = [];
  const used = new Set();
  for (const file of listFiles(root)) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    const hits = findRoleChecks(file, readFileSync(file, 'utf8'));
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
          continue;
        }
      }
      violations.push({ file: relative, ...hit });
    }
  }
  const staleAllowlist = allowlist.filter((_, index) => !used.has(index));
  return { violations, staleAllowlist };
}

function main() {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_ROOT;
  const { violations, staleAllowlist } = checkRoot(root);
  const prefix = root === DEFAULT_ROOT ? 'apps/cardhub/api/' : '';
  for (const v of violations) {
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
        '). Use isActiveAdmin(user) from src/trpc/active-admin.ts, which also rejects banned admins.',
    );
  }
  for (const entry of staleAllowlist) {
    console.error(
      'allowlist entry no longer matches anything: ' +
        entry.file +
        ' `' +
        entry.text +
        '`. Remove or update it in scripts/check-admin-role-checks.mjs.',
    );
  }
  if (violations.length || staleAllowlist.length) {
    console.error(
      'admin role check: ' +
        violations.length +
        ' violation(s), ' +
        staleAllowlist.length +
        ' stale allowlist entry(ies).',
    );
    process.exit(1);
  }
  console.log('admin role check: ok (' + ALLOWLIST.length + ' allowlisted checks).');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
