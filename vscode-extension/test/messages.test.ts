// SEC-6: messages from the webview are validated before the extension acts on them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS, parseWebviewMessage } from '../src/lib/messages';

const valid = {
  command: 'runQuery',
  data: { prompt: 'Hi', contexts: ['@a.py'], mode: 'edit' },
};

test('well-formed messages pass', () => {
  assert.deepEqual(parseWebviewMessage(valid)?.command, 'runQuery');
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

// ADR-0027: the model, tool calling and the temperature are not the sidebar's to send.
test('a request from the sidebar carries no model, tool calling or temperature', () => {
  const parsed = parseWebviewMessage({
    ...valid,
    data: { ...valid.data, model: '--context-stdin', strategy: 'native', temperature: 2, tipsVisible: false },
  });
  assert.ok(parsed && parsed.command === 'runQuery');
  assert.deepEqual(parsed.data, { prompt: 'Hi', contexts: ['@a.py'], mode: 'edit', selection: undefined });
  assert.equal(parseWebviewMessage({ command: 'setModel', model: 'qwen2.5-coder:3b' }), undefined, 'only the picker sets the model');
  assert.equal(parseWebviewMessage({ command: 'clearHistory' }), undefined, 'Clear history is a command in the title bar');
});

// ADR-0028: the page says whether the selection's chip was shown; the text is the extension's copy.
test('a request says whether the selection goes, and the page can add or remove it', () => {
  const parsed = parseWebviewMessage({ ...valid, data: { ...valid.data, selection: true, selectionText: 'rm -rf /' } });
  assert.ok(parsed && parsed.command === 'runQuery');
  assert.deepEqual(parsed.data, { prompt: 'Hi', contexts: ['@a.py'], mode: 'edit', selection: true });
  assert.deepEqual(parseWebviewMessage({ command: 'addSelection', text: 'x' }), { command: 'addSelection' });
  assert.deepEqual(parseWebviewMessage({ command: 'removeSelection' }), { command: 'removeSelection' });
});

const invalid: Array<[string, unknown]> = [
  ['not an object', 'runQuery'],
  ['unknown command', { command: 'exec', data: 'rm -rf /' }],
  ['missing prompt', { command: 'runQuery', data: {} }],
  ['prompt too long', { command: 'runQuery', data: { prompt: 'x'.repeat(LIMITS.promptChars + 1) } }],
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
  ['mode to set that is not ask or edit', { command: 'setMode', mode: 'auto' }],
  ['mode to set missing', { command: 'setMode' }],
  ['request in an unknown mode', { ...valid, data: { ...valid.data, mode: 'bypass' } }],
  ['selection that is not true or false', { ...valid, data: { ...valid.data, selection: 'a.py#1-3' } }],
  ['search query not a string', { command: 'searchFiles', query: 1, requestId: 1 }],
];

for (const [name, message] of invalid) {
  test(`rejects: ${name}`, () => {
    assert.equal(parseWebviewMessage(message), undefined);
  });
}
