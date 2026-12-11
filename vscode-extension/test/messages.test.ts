// SEC-6: messages from the webview are validated before the extension acts on them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS, parseWebviewMessage } from '../src/lib/messages';

const valid = {
  command: 'runQuery',
  data: { prompt: 'Hi', contexts: ['@a.py'], backend: 'simple', model: 'phi4-mini:3.8b', temperature: 0.2, mode: 'agent' },
};

test('well-formed messages pass', () => {
  assert.deepEqual(parseWebviewMessage(valid)?.command, 'runQuery');
  assert.deepEqual(parseWebviewMessage({ command: 'newChat' }), { command: 'newChat' });
  assert.deepEqual(parseWebviewMessage({ command: 'copy', index: 2 }), { command: 'copy', index: 2 });
  assert.deepEqual(parseWebviewMessage({ command: 'runQuery', data: { prompt: 'only a prompt' } })?.command, 'runQuery');
});

test('unknown fields are dropped', () => {
  const parsed = parseWebviewMessage({ ...valid, data: { ...valid.data, cliPath: '/tmp/evil.py' } });
  assert.ok(parsed && parsed.command === 'runQuery');
  assert.equal('cliPath' in parsed.data, false);
});

const invalid: Array<[string, unknown]> = [
  ['not an object', 'runQuery'],
  ['unknown command', { command: 'exec', data: 'rm -rf /' }],
  ['missing prompt', { command: 'runQuery', data: {} }],
  ['prompt too long', { command: 'runQuery', data: { prompt: 'x'.repeat(LIMITS.promptChars + 1) } }],
  ['unknown backend', { ...valid, data: { ...valid.data, backend: 'shell' } }],
  ['model that looks like an option', { ...valid, data: { ...valid.data, model: '--context-stdin' } }],
  ['model with a space', { ...valid, data: { ...valid.data, model: 'a b' } }],
  ['temperature out of range', { ...valid, data: { ...valid.data, temperature: 99 } }],
  ['temperature not a number', { ...valid, data: { ...valid.data, temperature: '0.1' } }],
  ['contexts not strings', { ...valid, data: { ...valid.data, contexts: [{}] } }],
  ['too many contexts', { ...valid, data: { ...valid.data, contexts: Array(LIMITS.contexts + 1).fill('x') } }],
  ['unknown mode', { ...valid, data: { ...valid.data, mode: 'root' } }],
  ['negative index', { command: 'copy', index: -1 }],
  ['fractional index', { command: 'openFile', index: 1.5 }],
  ['string index', { command: 'openFile', index: '0' }],
];

for (const [name, message] of invalid) {
  test(`rejects: ${name}`, () => {
    assert.equal(parseWebviewMessage(message), undefined);
  });
}
