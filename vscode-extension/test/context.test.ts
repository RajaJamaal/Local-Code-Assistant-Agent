// PERF-1 (extension side): only @ references, notes and the selection are sent.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatContext, MAX_CHARS_PER_ITEM, notesIn, referencesIn, selectedLines, selectionLabel } from '../src/lib/context';
import { XSS_NAME } from './helpers';

test('a Context entry is one reference, spaces included', () => {
  assert.deepEqual(referencesIn(['@', `@${XSS_NAME}`, ' @src/a.py '], ''), [XSS_NAME, 'src/a.py']);
});

test('references in the prompt end at a space or comma', () => {
  assert.deepEqual(referencesIn([], 'Fix @src/a.py, then @b.py and email me@x'), ['src/a.py', 'b.py']);
});

test('references are not repeated', () => {
  assert.deepEqual(referencesIn(['@a.py'], 'see @a.py'), ['a.py']);
});

test('entries without @ are notes', () => {
  assert.deepEqual(notesIn(['@a.py', ' use pytest ', '']), ['use pytest']);
});

test('the context lists notes, the selection, then each reference', () => {
  const text = formatContext({
    notes: ['use pytest'],
    selection: { path: 'a.py', startLine: 3, endLine: 4, text: 'x = 1\ny = 2' },
    references: [
      { ref: 'b.py', kind: 'file', text: 'print(1)' },
      { ref: 'pkg', kind: 'folder', entries: ['pkg/__init__.py'] },
      { ref: '../etc/passwd', kind: 'missing' },
    ],
  });
  assert.equal(
    text,
    [
      'Notes from the user:\nuse pytest',
      'Selected in a.py (lines 3-4):\nx = 1\ny = 2',
      '@b.py:\nprint(1)',
      '@pkg (folder):\npkg/__init__.py',
      '@../etc/passwd: not found in the workspace, or not allowed.',
    ].join('\n\n')
  );
});

test('nothing is sent when nothing was asked for', () => {
  assert.equal(formatContext({ notes: [], references: [] }), '');
  assert.equal(formatContext({ notes: [], references: [], selection: { path: 'a', startLine: 1, endLine: 1, text: '  ' } }), '');
});

test('each file is capped', () => {
  const text = formatContext({ notes: [], references: [{ ref: 'big', kind: 'file', text: 'z'.repeat(MAX_CHARS_PER_ITEM * 2) }] });
  assert.ok(text.length < MAX_CHARS_PER_ITEM + 100);
  assert.match(text, /\[cut at 8000 characters\]$/);
});

// ADR-0028: the selection's chip names its file and lines.
test('a selection is named by its file and the lines it covers', () => {
  const at = (line: number, character: number) => ({ line, character });
  assert.deepEqual(selectedLines(at(3, 4), at(5, 2)), { startLine: 4, endLine: 6 });
  assert.deepEqual(selectedLines(at(3, 0), at(6, 0)), { startLine: 4, endLine: 6 }, 'whole lines end at the start of the next');
  assert.deepEqual(selectedLines(at(3, 2), at(3, 9)), { startLine: 4, endLine: 4 });
  assert.equal(selectionLabel({ path: 'src/app.py', startLine: 4, endLine: 6 }), 'src/app.py#4-6');
  assert.equal(selectionLabel({ path: 'src/app.py', startLine: 4, endLine: 4 }), 'src/app.py#4');
});
