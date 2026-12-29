// SEC-4: @ references and opened files stay inside the workspace.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isInsideFolder, resolveInsideRoot, resolveTargetInsideRoot, workspaceReference } from '../src/lib/paths';

function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'lca-')));
  const root = join(base, 'proj');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, '.git'));
  mkdirSync(join(base, 'proj-evil'));
  writeFileSync(join(root, 'src', 'a.py'), 'x');
  writeFileSync(join(root, '.git', 'config'), 'x');
  writeFileSync(join(base, 'secret.txt'), 'key');
  writeFileSync(join(base, 'proj-evil', 'b.py'), 'x');
  symlinkSync(join(base, 'secret.txt'), join(root, 'innocent.txt'));
  symlinkSync(join(root, 'src'), join(root, 'alias'));
  return { base, root };
}

test('files and folders inside the workspace resolve', () => {
  const { root } = setup();
  assert.equal(resolveInsideRoot(root, 'src/a.py'), join(root, 'src', 'a.py'));
  assert.equal(resolveInsideRoot(root, 'src'), join(root, 'src'));
  assert.equal(resolveInsideRoot(root, join(root, 'src', 'a.py')), join(root, 'src', 'a.py'));
  assert.equal(resolveInsideRoot(root, 'alias/a.py'), join(root, 'src', 'a.py'));
});

const outside: Array<[string, string]> = [
  ['parent traversal', '../secret.txt'],
  ['deep traversal', '../../../../../../etc/passwd'],
  ['absolute path', '/etc/passwd'],
  ['sibling sharing the prefix', '../proj-evil/b.py'],
  ['symlink out of the workspace', 'innocent.txt'],
  ['off-limits folder', '.git/config'],
  ['missing file', 'src/nope.py'],
  ['empty', ''],
];

for (const [name, ref] of outside) {
  test(`refuses: ${name}`, () => {
    const { root } = setup();
    assert.equal(resolveInsideRoot(root, ref), undefined);
  });
}

// ADR-0006: a proposed file is applied only inside the workspace, even if it does not exist yet.
test('a proposed file may be new, in new folders', () => {
  const { root } = setup();
  assert.equal(resolveTargetInsideRoot(root, 'src/a.py'), join(root, 'src', 'a.py'));
  assert.equal(resolveTargetInsideRoot(root, 'src/new.py'), join(root, 'src', 'new.py'));
  assert.equal(resolveTargetInsideRoot(root, 'pkg/sub/new.py'), join(root, 'pkg', 'sub', 'new.py'));
  assert.equal(resolveTargetInsideRoot(root, 'alias/new.py'), join(root, 'src', 'new.py'));
});

test('a proposed file outside the workspace or in an off-limits folder is refused', () => {
  const { root } = setup();
  for (const ref of ['../secret.txt', '../proj-evil/x.py', 'src/../../x.py', '/etc/passwd', '.git/hooks/pre-commit', 'innocent.txt', '', '.', 'a\0b']) {
    assert.equal(resolveTargetInsideRoot(root, ref), undefined, ref);
  }
});

// ADR-0028: a file or folder from the Explorer becomes an `@` chip only inside the workspace.
test('a file or folder chosen in VS Code becomes an @ reference, only inside the workspace', () => {
  const { base, root } = setup();
  assert.equal(workspaceReference(root, join(root, 'src', 'a.py')), '@src/a.py');
  assert.equal(workspaceReference(root, join(root, 'src')), '@src');
  assert.equal(workspaceReference(root, join(root, 'alias', 'a.py')), '@src/a.py', 'a link is named by where it leads');
  for (const target of [root, join(base, 'secret.txt'), join(root, 'innocent.txt'), join(root, '.git', 'config'), join(base, 'proj-evil', 'b.py')]) {
    assert.equal(workspaceReference(root, target), undefined, target);
  }
});

test('a file is inside a folder only below it, not beside it', () => {
  assert.equal(isInsideFolder('/w/proj', '/w/proj/src/a.py'), true);
  assert.equal(isInsideFolder('/w/proj', '/w/proj'), true);
  assert.equal(isInsideFolder('/w/proj', '/w/proj-evil/a.py'), false);
  assert.equal(isInsideFolder('/w/proj', '/w/a.py'), false);
});
