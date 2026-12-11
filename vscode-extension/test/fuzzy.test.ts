// BUG-7: @ suggestions search the whole workspace with fuzzy matching.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fuzzyMatch, fuzzySearch } from '../src/lib/fuzzy';

const PATHS = [
  'README.md',
  'src/extension.ts',
  'src/lib/agentClient.ts',
  'src/lib/paths.ts',
  'src/review.ts',
  'test/extension.test.ts',
  'docs/adr/0006-review-changes-before-applying.md',
  'media/webview.js',
  'src/',
  'src/lib/',
];

test('characters match in order, ignoring case', () => {
  assert.ok(fuzzyMatch('extts', 'src/extension.ts'));
  assert.ok(fuzzyMatch('EXT', 'src/extension.ts'));
  assert.equal(fuzzyMatch('tsext', 'src/extension.ts'), undefined);
  assert.equal(fuzzyMatch('zzz', 'src/extension.ts'), undefined);
});

test('positions point at the matched characters', () => {
  const match = fuzzyMatch('rev', 'src/review.ts');
  assert.deepEqual(match?.positions, [4, 5, 6]);
  const spread = fuzzyMatch('slp', 'src/lib/paths.ts');
  assert.ok(spread);
  assert.deepEqual(spread.positions.map((p) => 'src/lib/paths.ts'[p]).join(''), 'slp');
});

test('a match in the file name ranks above one spread over folders', () => {
  const [first] = fuzzySearch('paths', PATHS);
  assert.equal(first.path, 'src/lib/paths.ts');
  const names = fuzzySearch('ext', PATHS).map((m) => m.path);
  assert.deepEqual(names.slice(0, 2), ['src/extension.ts', 'test/extension.test.ts']);
});

test('word starts and runs beat scattered characters', () => {
  const ranked = fuzzySearch('ac', ['src/lib/apache.ts', 'src/lib/agentClient.ts']).map((m) => m.path);
  assert.equal(ranked[0], 'src/lib/agentClient.ts');
  const run = fuzzyMatch('view', 'media/webview.js');
  const scattered = fuzzyMatch('view', 'src/lib/verify-ie-workaround.ts');
  assert.ok(run && scattered && run.score > scattered.score);
});

test('folders match, and spaces in the query are ignored', () => {
  assert.ok(fuzzySearch('src/lib', PATHS).some((m) => m.path === 'src/lib/'));
  assert.equal(fuzzySearch('review ts', PATHS)[0].path, 'src/review.ts');
});

test('an empty query lists the shallowest paths first', () => {
  const paths = fuzzySearch('', PATHS, 3).map((m) => m.path);
  assert.deepEqual(paths, ['README.md', 'src/', 'media/webview.js']);
});

test('the limit is respected and a big workspace is searched quickly', () => {
  const many = Array.from({ length: 20_000 }, (_, i) => `pkg${i % 50}/module_${i}/file_${i}.py`);
  many.push('deep/inside/the/tree/target_widget.py');
  const started = Date.now();
  const results = fuzzySearch('targwid', many, 5);
  assert.ok(Date.now() - started < 500);
  assert.equal(results[0].path, 'deep/inside/the/tree/target_widget.py');
  assert.ok(results.length <= 5);
});
