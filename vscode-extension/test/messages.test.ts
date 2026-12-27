// SEC-6: messages from the webview are validated before the extension acts on them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS, parseWebviewMessage } from '../src/lib/messages';

const valid = {
  command: 'runQuery',
  data: { prompt: 'Hi', contexts: ['@a.py'], strategy: 'native', model: 'phi4-mini:3.8b', temperature: 0.2 },
};

test('well-formed messages pass', () => {
  assert.deepEqual(parseWebviewMessage(valid)?.command, 'runQuery');
  assert.deepEqual(parseWebviewMessage({ command: 'clearHistory' }), { command: 'clearHistory' });
  assert.equal(parseWebviewMessage({ command: 'newChat' }), undefined, 'removed in Phase 5');
  assert.deepEqual(parseWebviewMessage({ command: 'stop', extra: 1 }), { command: 'stop' });
  assert.deepEqual(parseWebviewMessage({ command: 'applyChange', id: 'abcs1-2' }), { command: 'applyChange', id: 'abcs1-2' });
  assert.deepEqual(parseWebviewMessage({ command: 'rejectAll', setId: 'abcs1' }), { command: 'rejectAll', setId: 'abcs1' });
  assert.deepEqual(parseWebviewMessage({ command: 'undoApply', setId: 'abcs1' }), { command: 'undoApply', setId: 'abcs1' });
  assert.deepEqual(parseWebviewMessage({ command: 'copy', index: 2 }), { command: 'copy', index: 2 });
  assert.deepEqual(parseWebviewMessage({ command: 'outcomeAction', action: 'runAgain', index: 0 }), {
    command: 'outcomeAction',
    action: 'runAgain',
    index: 0,
  });
  assert.deepEqual(parseWebviewMessage({ command: 'runQuery', data: { prompt: 'only a prompt' } })?.command, 'runQuery');
  assert.deepEqual(parseWebviewMessage({ command: 'selectModel' }), { command: 'selectModel' });
  assert.deepEqual(parseWebviewMessage({ command: 'setModel', model: 'qwen2.5-coder:3b' }), {
    command: 'setModel',
    model: 'qwen2.5-coder:3b',
  });
  assert.deepEqual(parseWebviewMessage({ command: 'setMode', mode: 'ask' }), { command: 'setMode', mode: 'ask' });
  const asked = parseWebviewMessage({ command: 'runQuery', data: { prompt: 'Why?', mode: 'ask' } });
  assert.ok(asked && asked.command === 'runQuery' && asked.data.mode === 'ask');
  assert.deepEqual(parseWebviewMessage({ command: 'searchFiles', query: 'ext', requestId: 3 }), {
    command: 'searchFiles',
    query: 'ext',
    requestId: 3,
  });
});

test('unknown fields are dropped', () => {
  const parsed = parseWebviewMessage({ ...valid, data: { ...valid.data, pythonPath: '/tmp/evil', backend: 'simple' } });
  assert.ok(parsed && parsed.command === 'runQuery');
  assert.equal('pythonPath' in parsed.data, false);
  assert.equal('backend' in parsed.data, false);
});

const invalid: Array<[string, unknown]> = [
  ['not an object', 'runQuery'],
  ['unknown command', { command: 'exec', data: 'rm -rf /' }],
  ['missing prompt', { command: 'runQuery', data: {} }],
  ['prompt too long', { command: 'runQuery', data: { prompt: 'x'.repeat(LIMITS.promptChars + 1) } }],
  ['unknown strategy', { ...valid, data: { ...valid.data, strategy: 'shell' } }],
  ['model that looks like an option', { ...valid, data: { ...valid.data, model: '--context-stdin' } }],
  ['model with a space', { ...valid, data: { ...valid.data, model: 'a b' } }],
  ['temperature out of range', { ...valid, data: { ...valid.data, temperature: 99 } }],
  ['temperature not a number', { ...valid, data: { ...valid.data, temperature: '0.1' } }],
  ['contexts not strings', { ...valid, data: { ...valid.data, contexts: [{}] } }],
  ['too many contexts', { ...valid, data: { ...valid.data, contexts: Array(LIMITS.contexts + 1).fill('x') } }],
  ['negative index', { command: 'copy', index: -1 }],
  ['fractional index', { command: 'openFile', index: 1.5 }],
  ['string index', { command: 'openFile', index: '0' }],
  ['unknown card action', { command: 'outcomeAction', action: 'deleteEverything', index: 0 }],
  ['card action without an index', { command: 'outcomeAction', action: 'runAgain' }],
  ['change id with a path', { command: 'applyChange', id: '../../etc/passwd' }],
  ['change id that is not a string', { command: 'reviewChange', id: 1 }],
  ['set id with spaces', { command: 'applyAll', setId: 'a b' }],
  ['undo without a set id', { command: 'undoApply' }],
  ['search query too long', { command: 'searchFiles', query: 'x'.repeat(LIMITS.searchChars + 1), requestId: 1 }],
  ['search without a request id', { command: 'searchFiles', query: 'x' }],
  ['model to set that looks like an option', { command: 'setModel', model: '--help' }],
  ['model to set missing', { command: 'setModel' }],
  ['mode to set that is not ask or edit', { command: 'setMode', mode: 'auto' }],
  ['mode to set missing', { command: 'setMode' }],
  ['request in an unknown mode', { ...valid, data: { ...valid.data, mode: 'bypass' } }],
  ['search query not a string', { command: 'searchFiles', query: 1, requestId: 1 }],
];

for (const [name, message] of invalid) {
  test(`rejects: ${name}`, () => {
    assert.equal(parseWebviewMessage(message), undefined);
  });
}
