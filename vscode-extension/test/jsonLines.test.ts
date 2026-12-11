import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LineDecoder, MAX_LINE_CHARS } from '../src/lib/jsonLines';

test('lines split across chunks are joined', () => {
  const decoder = new LineDecoder();
  assert.deepEqual(decoder.push('{"a":'), []);
  assert.deepEqual(decoder.push('1}\n{"b"'), ['{"a":1}']);
  assert.deepEqual(decoder.push(':2}\n\n'), ['{"b":2}', '']);
});

test('CRLF endings are removed', () => {
  assert.deepEqual(new LineDecoder().push('x\r\ny\n'), ['x', 'y']);
});

test('a line over the limit is dropped, and the next line is kept', () => {
  const decoder = new LineDecoder();
  let overflows = 0;
  const big = 'x'.repeat(MAX_LINE_CHARS);
  assert.deepEqual(decoder.push(big, () => overflows++), []);
  assert.deepEqual(decoder.push('more', () => overflows++), []);
  assert.equal(overflows, 1);
  assert.deepEqual(decoder.push('rest\nnext\n'), ['next']);
});
