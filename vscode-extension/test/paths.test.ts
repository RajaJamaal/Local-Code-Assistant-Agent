// SEC-4: @ references and opened files stay inside the workspace.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveInsideRoot } from '../src/lib/paths';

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
