import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { ALLOWLIST, checkRoot, findRoleChecks } from './check-admin-role-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const script = path.join(here, 'check-admin-role-checks.mjs');
const apiRoot = path.join(repoRoot, 'apps/cardhub/api');

const violations = [
  ['strict equality', "if (user.role === 'admin') {}"],
  ['loose equality', "if (user.role == 'admin') {}"],
  ['strict inequality', "if (user.role !== 'admin') {}"],
  ['loose inequality', "if (user.role != 'admin') {}"],
  ['reversed operands', "if ('admin' === user.role) {}"],
  ['reversed loose inequality', "if ('admin' != ctx.user.role) {}"],
  ['double quotes', 'if (user.role === "admin") {}'],
  ['template literal', 'if (user.role === QadminQ) {}'],
  ['destructured role', "const { role } = user; if (role === 'admin') {}"],
  ['renamed destructured role', "const { role: r } = ctx.user; if (r !== 'admin') {}"],
  ['destructured parameter', "function f({ role }) { return role === 'admin'; }"],
  ['alias of role', "const r = user.role; const s = r; if ('admin' == s) {}"],
  ['bare role parameter', "function f(role: string) { return role === 'admin'; }"],
  ['optional chaining', "if (user?.role === 'admin') {}"],
  ['optional chaining on nested user', "if (ctx.user?.role !== 'admin') {}"],
  ['ctx.user.role', "if (ctx.user.role === 'admin') {}"],
  ['bracket access', "if (user['role'] === 'admin') {}"],
  ['parentheses and as const', "if ((user.role) === ('admin' as const)) {}"],
  ['non-null assertion', "if (user!.role === 'admin') {}"],
  ["switch (role) case 'admin'", "switch (user.role) { case 'admin': break; default: break; }"],
  [
    "switch (role) case 'admin' via destructuring",
    "const { role } = user; switch (role) { case 'user': break; case 'admin': break; }",
  ],
  ['switch on admin with case role', "switch ('admin') { case user.role: break; }"],
  ["['admin'].includes(role)", "if (['admin'].includes(user.role)) {}"],
  [
    'list includes destructured role',
    "const { role } = user; if (['mod', 'admin'].includes(role)) {}",
  ],
  ['list indexOf role', "if (['admin'].indexOf(ctx.user.role) >= 0) {}"],
  ['Set of admin has role', "if (new Set(['admin']).has(user.role)) {}"],
  ['role includes admin', "if (user.role.includes('admin')) {}"],
];

for (const [name, code] of violations) {
  test('flags ' + name, () => {
    const hits = findRoleChecks('sample.ts', code.replaceAll('Q', String.fromCharCode(96)));
    assert.equal(hits.length, 1, code);
  });
}

const allowed = [
  ['role compared with user', "if (user.role === 'user') {}"],
  ['role assignment', "const row = { role: 'admin' };"],
  ['role type union', "type R = { role: 'user' | 'admin' };"],
  ['isActiveAdmin call', 'if (isActiveAdmin(ctx.user)) {}'],
  ['isActiveAdmin negated', 'if (!isActiveAdmin(requester)) {}'],
  ['admin in a comment', "// user.role === 'admin'\nconst x = 1;"],
  ['admin in a string', 'const msg = "role === \'admin\'";'],
  ['property named admin', 'if (user.role === flags.admin) {}'],
  ['list without admin', "if (['mod'].includes(user.role)) {}"],
  ['unrelated identifier', "if (status === 'admin') {}"],
  ['switch on a non-role', "switch (kind) { case 'admin': break; }"],
  ['Object.assign data', "await prisma.user.update({ data: { role: 'admin' } });"],
];

for (const [name, code] of allowed) {
  test('does not flag ' + name, () => {
    assert.deepEqual(
      findRoleChecks('sample.ts', code).map(({ line, text }) => ({ line, text })),
      [],
    );
  });
}

test('reports line and column', () => {
  const hits = findRoleChecks('sample.ts', "const a = 1;\nif (user.role === 'admin') {}\n");
  assert.equal(hits[0].line, 2);
  assert.equal(hits[0].column, 5);
});

test('the repository passes, and every allowlist entry is used', () => {
  const { violations: found, staleAllowlist } = checkRoot(apiRoot);
  // Compare plain data only. Comparing raw records once expanded AST objects and ran out of memory.
  assert.deepEqual(
    found.map(({ file, line, text }) => ({ file, line, text })),
    [],
  );
  assert.deepEqual(
    staleAllowlist.map(({ file, text }) => ({ file, text })),
    [],
  );
  assert.equal(ALLOWLIST.length, 3);
  for (const entry of ALLOWLIST) assert.ok(entry.reason.length > 20, entry.file);
});

function withTempApi(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'admin-role-check-'));
  try {
    cpSync(apiRoot, dir, {
      recursive: true,
      filter: (src) => !src.includes(path.sep + 'node_modules') && !src.includes(path.sep + 'dist'),
    });
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('allowlisted text in another file is still a violation', () => {
  withTempApi((dir) => {
    mkdirSync(path.join(dir, 'src/modules/other'), { recursive: true });
    writeFileSync(
      path.join(dir, 'src/modules/other/other.ts'),
      "export const x = (target: { role: string }) => target.role === 'admin';\n",
    );
    const { violations: found } = checkRoot(dir);
    assert.deepEqual(
      found.map((v) => v.file),
      ['src/modules/other/other.ts'],
    );
  });
});

test('a second copy of allowlisted text in the same file is a violation', () => {
  withTempApi((dir) => {
    const file = path.join(dir, 'src/modules/admin/governance.router.ts');
    writeFileSync(
      file,
      "\nexport const extra = (target: { role: string }) => target.role === 'admin';\n",
      { flag: 'a' },
    );
    const { violations: found } = checkRoot(dir);
    assert.equal(found.length, 1);
  });
});

test('a stale allowlist entry fails the check', () => {
  withTempApi((dir) => {
    const { staleAllowlist } = checkRoot(dir, [
      ...ALLOWLIST,
      {
        file: 'src/gone.ts',
        text: "gone.role === 'admin'",
        reason: 'no longer exists in the tree',
      },
    ]);
    assert.equal(staleAllowlist.length, 1);
  });
});

test('the CLI exits 1 on a violation and 0 on the clean tree', () => {
  withTempApi((dir) => {
    const clean = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
    assert.equal(clean.status, 0, clean.stderr);
    writeFileSync(
      path.join(dir, 'src/modules/other-violation.ts'),
      "export const canDelete = (user: { role: string }) => ['admin'].includes(user.role);\n",
    );
    const dirty = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
    assert.equal(dirty.status, 1);
    assert.match(dirty.stderr, /other-violation\.ts:1:\d+: direct admin role check/);
  });
});

const SIBLING_ENTRY = {
  file: 'src/trpc/trpc-base.ts',
  text: "ctx.user.role !== 'admin'",
  reason: 'adminProcedure separates non-admins before the banned-admin check',
  requiresSiblingCall: { name: 'isActiveAdmin', firstArgument: 'ctx.user' },
};

function withTrpcBase(dir, source) {
  writeFileSync(path.join(dir, 'src/trpc/trpc-base.ts'), source);
  return checkRoot(dir, [
    ...ALLOWLIST.filter((e) => e.file !== 'src/trpc/trpc-base.ts'),
    SIBLING_ENTRY,
  ]);
}

test('requiresSiblingCall: allows the comparison when the same callback calls isActiveAdmin(ctx.user)', () => {
  withTempApi((dir) => {
    const { violations: found } = withTrpcBase(
      dir,
      [
        'export const adminProcedure = trpc.procedure.use(({ ctx, next }) => {',
        "  if (ctx.user.role !== 'admin') throw forbidden();",
        '  if (!isActiveAdmin(ctx.user)) throw userBanned();',
        '  return next();',
        '});',
        '',
      ].join('\n'),
    );
    assert.deepEqual(
      found.map(({ file, line, text }) => ({ file, line, text })),
      [],
    );
  });
});

test('requiresSiblingCall: reports the comparison when the same callback lost isActiveAdmin(ctx.user)', () => {
  withTempApi((dir) => {
    const { violations: found } = withTrpcBase(
      dir,
      [
        'export const adminProcedure = trpc.procedure.use(({ ctx, next }) => {',
        "  if (ctx.user.role !== 'admin') throw forbidden();",
        '  return next();',
        '});',
        '',
      ].join('\n'),
    );
    assert.equal(found.length, 1);
    assert.match(found[0].description, /same function checks isActiveAdmin\(ctx\.user\)/);
  });
});

test('requiresSiblingCall: a call in another function does not count', () => {
  withTempApi((dir) => {
    const { violations: found } = withTrpcBase(
      dir,
      [
        'export const adminProcedure = trpc.procedure.use(({ ctx, next }) => {',
        "  if (ctx.user.role !== 'admin') throw forbidden();",
        '  return next();',
        '});',
        'export function elsewhere(ctx) {',
        '  return isActiveAdmin(ctx.user);',
        '}',
        '',
      ].join('\n'),
    );
    assert.equal(found.length, 1);
  });
});

test('requiresSiblingCall: a call in a nested function does not count', () => {
  withTempApi((dir) => {
    const { violations: found } = withTrpcBase(
      dir,
      [
        'export const adminProcedure = trpc.procedure.use(({ ctx, next }) => {',
        "  if (ctx.user.role !== 'admin') throw forbidden();",
        '  const later = () => isActiveAdmin(ctx.user);',
        '  return next(later);',
        '});',
        '',
      ].join('\n'),
    );
    assert.equal(found.length, 1);
  });
});

test('requiresSiblingCall: isActiveAdmin with another argument does not count', () => {
  withTempApi((dir) => {
    const { violations: found } = withTrpcBase(
      dir,
      [
        'export const adminProcedure = trpc.procedure.use(({ ctx, next }) => {',
        "  if (ctx.user.role !== 'admin') throw forbidden();",
        '  if (!isActiveAdmin(other)) throw userBanned();',
        '  return next();',
        '});',
        '',
      ].join('\n'),
    );
    assert.equal(found.length, 1);
  });
});

const siblingCase = (lines) =>
  [
    'export const adminProcedure = trpc.procedure.use(({ ctx, next }) => {',
    "  if (ctx.user.role !== 'admin') throw forbidden();",
    ...lines,
    '});',
    '',
  ].join('\n');

const rejectedSiblingCases = {
  'a bare statement isActiveAdmin(ctx.user);': ['  isActiveAdmin(ctx.user);', '  return next();'],
  'the check after return next()': [
    '  return next();',
    '  if (!isActiveAdmin(ctx.user)) throw userBanned();',
  ],
  'the check inside if (false)': [
    '  if (false) {',
    '    if (!isActiveAdmin(ctx.user)) throw userBanned();',
    '  }',
    '  return next();',
  ],
  'the check inside if (0)': [
    '  if (0) {',
    '    if (!isActiveAdmin(ctx.user)) throw userBanned();',
    '  }',
    '  return next();',
  ],
  'a member call helpers.isActiveAdmin(ctx.user)': [
    '  if (!helpers.isActiveAdmin(ctx.user)) throw userBanned();',
    '  return next();',
  ],
  'a check whose result does not decide a throw': [
    '  if (!isActiveAdmin(ctx.user)) log();',
    '  return next();',
  ],
};

for (const [name, lines] of Object.entries(rejectedSiblingCases)) {
  test('requiresSiblingCall rejects ' + name, () => {
    withTempApi((dir) => {
      const { violations: found } = withTrpcBase(dir, siblingCase(lines));
      assert.equal(found.length, 1);
    });
  });
}

test('requiresSiblingCall allows if (isActiveAdmin(ctx.user)) ... else throw before next()', () => {
  withTempApi((dir) => {
    const { violations: found } = withTrpcBase(
      dir,
      siblingCase([
        '  if (isActiveAdmin(ctx.user)) {',
        '    log();',
        '  } else {',
        '    throw userBanned();',
        '  }',
        '  return next();',
      ]),
    );
    assert.deepEqual(
      found.map(({ file, line, text }) => ({ file, line, text })),
      [],
    );
  });
});

test('violations are plain data without AST nodes', () => {
  withTempApi((dir) => {
    const { violations: found } = withTrpcBase(
      dir,
      siblingCase(['  isActiveAdmin(ctx.user);', '  return next();']),
    );
    assert.deepEqual(Object.keys(found[0]).sort(), [
      'column',
      'description',
      'file',
      'kind',
      'line',
      'text',
    ]);
  });
});

function withTempRepo(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'admin-role-check-repo-'));
  const skip = (src) =>
    !src.includes(path.sep + 'node_modules') && !src.includes(path.sep + 'dist');
  try {
    symlinkSync(path.join(repoRoot, 'node_modules'), path.join(dir, 'node_modules'));
    cpSync(path.join(repoRoot, 'scripts'), path.join(dir, 'scripts'), {
      recursive: true,
      filter: skip,
    });
    cpSync(path.join(repoRoot, 'packages/stores'), path.join(dir, 'packages/stores'), {
      recursive: true,
      filter: skip,
    });
    for (const app of ['api', 'web']) {
      cpSync(path.join(repoRoot, 'apps/cardhub', app), path.join(dir, 'apps/cardhub', app), {
        recursive: true,
        filter: skip,
      });
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the default CLI scans web too and passes on the repository', () => {
  withTempRepo((dir) => {
    const clean = spawnSync(
      process.execPath,
      [path.join(dir, 'scripts/check-admin-role-checks.mjs')],
      { encoding: 'utf8' },
    );
    assert.equal(clean.status, 0, clean.stderr);
    assert.match(clean.stdout, /ok \(7 allowlisted checks\)/);
  });
});

test('the default CLI fails on a direct admin role check in web', () => {
  withTempRepo((dir) => {
    writeFileSync(
      path.join(dir, 'apps/cardhub/web/src/zz-violation.tsx'),
      "export const canEdit = (user: { role: string }) => user.role === 'admin';\n",
    );
    const dirty = spawnSync(
      process.execPath,
      [path.join(dir, 'scripts/check-admin-role-checks.mjs')],
      { encoding: 'utf8' },
    );
    assert.equal(dirty.status, 1);
    assert.match(dirty.stderr, /apps\/cardhub\/web\/src\/zz-violation\.tsx:1:\d+/);
    assert.match(dirty.stderr, /session\.isActiveAdmin/);
  });
});

test('the default CLI still fails on a direct admin role check in api', () => {
  withTempRepo((dir) => {
    writeFileSync(
      path.join(dir, 'apps/cardhub/api/src/zz-violation.ts'),
      "export const canEdit = (user: { role: string }) => user.role === 'admin';\n",
    );
    const dirty = spawnSync(
      process.execPath,
      [path.join(dir, 'scripts/check-admin-role-checks.mjs')],
      { encoding: 'utf8' },
    );
    assert.equal(dirty.status, 1);
    assert.match(dirty.stderr, /apps\/cardhub\/api\/src\/zz-violation\.ts:1:\d+/);
  });
});

test('a web allowlist entry does not excuse the same text in another web file', () => {
  withTempRepo((dir) => {
    writeFileSync(
      path.join(dir, 'apps/cardhub/web/src/pages/other.tsx'),
      "export const badge = (me: { data: { role: string } }) => me.data.role === 'admin';\n",
    );
    const dirty = spawnSync(
      process.execPath,
      [path.join(dir, 'scripts/check-admin-role-checks.mjs')],
      { encoding: 'utf8' },
    );
    assert.equal(dirty.status, 1);
    assert.match(dirty.stderr, /pages\/other\.tsx/);
  });
});

function runCli(args) {
  return spawnSync(process.execPath, args, { encoding: 'utf8' });
}

test('the default CLI fails when packages/stores gets a session.isAdmin display check (AC3)', () => {
  withTempRepo((dir) => {
    writeFileSync(
      path.join(dir, 'packages/stores/src/zz-sample.ts'),
      'export const showAdminActions = (session: { isAdmin: boolean }) => session.isAdmin;\n',
    );
    const dirty = runCli([path.join(dir, 'scripts/check-admin-role-checks.mjs')]);
    assert.equal(dirty.status, 1);
    assert.match(dirty.stderr, /packages\/stores\/src\/zz-sample\.ts:1:\d+/);
    assert.match(dirty.stderr, /session\.isAdmin/);
  });
});

test('the default CLI fails on a new session.isAdmin use in web', () => {
  withTempRepo((dir) => {
    writeFileSync(
      path.join(dir, 'apps/cardhub/web/src/zz-isadmin.tsx'),
      'export const show = (session: { isAdmin: boolean }) => (session.isAdmin ? 1 : 0);\n',
    );
    const dirty = runCli([path.join(dir, 'scripts/check-admin-role-checks.mjs')]);
    assert.equal(dirty.status, 1);
    assert.match(dirty.stderr, /zz-isadmin\.tsx:1:\d+/);
  });
});

test('a web directory argument uses the web allowlist (AC3)', () => {
  const clean = runCli([script, path.join(repoRoot, 'apps/cardhub/web')]);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /ok \(3 allowlisted checks\)/);
});

test('a stores directory argument passes on the repository stores', () => {
  const clean = runCli([script, path.join(repoRoot, 'packages/stores')]);
  assert.equal(clean.status, 0, clean.stderr);
});
