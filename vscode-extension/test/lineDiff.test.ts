// The +n −m of a proposed change (UX-5): the counts of the shortest line diff.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineCounts, splitLines } from '../src/lib/lineDiff';

test('a new file adds each of its lines', () => {
  assert.deepEqual(lineCounts(undefined, 'a\nb\n'), { added: 2, removed: 0 });
  assert.deepEqual(lineCounts(undefined, ''), { added: 0, removed: 0 });
  assert.deepEqual(lineCounts(undefined, 'no newline'), { added: 1, removed: 0 });
});

test('a changed line counts as one removed and one added', () => {
  assert.deepEqual(lineCounts('x = 1\ny = 2\nz = 3\n', 'x = 1\ny = 20\nz = 3\n'), { added: 1, removed: 1 });
});

test('lines added or removed in the middle count alone', () => {
  assert.deepEqual(lineCounts('a\nd\n', 'a\nb\nc\nd\n'), { added: 2, removed: 0 });
  assert.deepEqual(lineCounts('a\nb\nc\nd\n', 'a\nd\n'), { added: 0, removed: 2 });
});

test('an unchanged file, or one that changes only its line endings, has no changed lines', () => {
  assert.deepEqual(lineCounts('a\nb\n', 'a\nb\n'), { added: 0, removed: 0 });
  assert.deepEqual(lineCounts('a\r\nb\r\n', 'a\nb\n'), { added: 0, removed: 0 });
});

test('a last line that gains a line ending changes, as in git', () => {
  assert.deepEqual(splitLines('a\nb'), ['a\n', 'b']);
  assert.deepEqual(lineCounts('a\nb', 'a\nb\n'), { added: 1, removed: 1 });
});

test('lines in a new order count as the fewest moves', () => {
  // The longest common sequence of a b c and c b a is one line long.
  assert.deepEqual(lineCounts('a\nb\nc\n', 'c\nb\na\n'), { added: 2, removed: 2 });
});

test('a diff longer than the limit counts every line between the shared start and end', () => {
  const before = ['keep', 'a', 'b', 'c', 'd', 'keep too'].join('\n');
  const after = ['keep', 'a', 'x', 'c', 'y', 'keep too'].join('\n');
  assert.deepEqual(lineCounts(before, after), { added: 2, removed: 2 });
  assert.deepEqual(lineCounts(before, after, 2), { added: 3, removed: 3 });
});

test('the counts match a longest common subsequence on random texts', () => {
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const text = () => Array.from({ length: Math.floor(random() * 9) }, () => 'abc'[Math.floor(random() * 3)]);
  for (let trial = 0; trial < 500; trial++) {
    const a = text();
    const b = text();
    const common = lcsLength(a, b);
    const counts = lineCounts(a.map((l) => `${l}\n`).join(''), b.map((l) => `${l}\n`).join(''));
    assert.deepEqual(counts, { added: b.length - common, removed: a.length - common }, `${a} -> ${b}`);
  }
});

test('a large file with one change is counted quickly', () => {
  const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}\n`);
  const changed = [...lines];
  changed[2500] = 'changed\n';
  const started = Date.now();
  assert.deepEqual(lineCounts(lines.join(''), changed.join('')), { added: 1, removed: 1 });
  assert.ok(Date.now() - started < 500);
});

function lcsLength(a: string[], b: string[]): number {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      table[i][j] = a[i - 1] === b[j - 1] ? table[i - 1][j - 1] + 1 : Math.max(table[i - 1][j], table[i][j - 1]);
    }
  }
  return table[a.length][b.length];
}
