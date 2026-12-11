// BUG-7: the @ index holds the whole workspace and follows file changes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXCLUDE_GLOB, isIndexable, PathIndex } from '../src/lib/pathIndex';

test('files and the folders above them are listed', () => {
  const index = new PathIndex(['src/lib/a.ts', 'src/b.ts', 'README.md']);
  assert.equal(index.size, 3);
  assert.deepEqual([...index.paths()].sort(), ['README.md', 'src/', 'src/b.ts', 'src/lib/', 'src/lib/a.ts']);
  assert.ok(index.has('src/lib'));
  assert.ok(index.has('src/b.ts'));
});

test('off-limits and malformed paths are never held', () => {
  for (const bad of ['.git/config', 'node_modules/x/index.js', 'a/.venv/lib.py', '../outside.py', '/etc/passwd', 'C:/x.py', '']) {
    assert.equal(isIndexable(bad), false, bad);
  }
  assert.ok(isIndexable('src/app.py'));
  assert.ok(isIndexable('src\\win.py'));
  const index = new PathIndex(['.git/HEAD', 'src\\win.py']);
  assert.deepEqual([...index.paths()], ['src/', 'src/win.py']);
});

test('removing a file drops folders left empty', () => {
  const index = new PathIndex(['src/lib/a.ts', 'src/b.ts']);
  assert.equal(index.remove('src/lib/a.ts'), 1);
  assert.equal(index.has('src/lib'), false);
  assert.ok(index.has('src'));
});

test('removing a folder removes every file beneath it', () => {
  const index = new PathIndex(['src/lib/a.ts', 'src/lib/deep/b.ts', 'src/c.ts', 'srcx/d.ts']);
  assert.equal(index.remove('src/lib'), 2);
  assert.deepEqual([...index.paths()].sort(), ['src/', 'src/c.ts', 'srcx/', 'srcx/d.ts']);
  assert.equal(index.remove('missing'), 0);
});

test('adding twice counts once, and the size is capped', () => {
  const index = new PathIndex([], 2);
  assert.ok(index.add('a.py'));
  assert.equal(index.add('a.py'), false);
  assert.ok(index.add('b/c.py'));
  assert.equal(index.add('d.py'), false);
  assert.equal(index.size, 2);
  index.remove('b/c.py');
  assert.equal(index.has('b'), false);
});

test('the findFiles exclude glob names every off-limits folder', () => {
  for (const part of ['.git', 'node_modules', '.venv']) assert.ok(EXCLUDE_GLOB.includes(part));
  assert.ok(EXCLUDE_GLOB.startsWith('**/{') && EXCLUDE_GLOB.endsWith('}/**'));
});
