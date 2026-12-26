// Contract test (ADR-0005): every message in protocol/examples.json matches
// this extension's shapes. tests/test_protocol.py checks the same file
// against the Python models, so both sides agree on each message.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  isResultOf,
  matches,
  Method,
  NOTIFICATIONS,
  parseServerMessage,
  REQUESTS,
  requestLine,
} from '../src/lib/protocol';

interface Example {
  name: string;
  from: 'client' | 'server';
  responseTo?: Method;
  message: Record<string, unknown>;
}

const EXAMPLES: Example[] = JSON.parse(
  readFileSync(join(__dirname, '..', '..', '..', 'protocol', 'examples.json'), 'utf8')
).messages;

for (const example of EXAMPLES) {
  test(`contract: ${example.name}`, () => {
    const { message } = example;
    assert.equal(message.jsonrpc, '2.0');
    if (example.from === 'client') {
      const method = message.method as Method;
      assert.ok(REQUESTS[method], `unknown method ${method}`);
      assert.ok(matches(REQUESTS[method].params, message.params, true), JSON.stringify(message.params));
      const line = requestLine(message.id as number, method, message.params as object);
      assert.deepEqual(JSON.parse(line), message, 'requestLine builds the same message');
      return;
    }
    const parsed = parseServerMessage(message);
    assert.ok(parsed, 'the client accepts it');
    if (parsed.kind === 'notification') {
      assert.ok(matches(NOTIFICATIONS[parsed.method], message.params, true), 'no unknown fields');
    } else if (parsed.kind === 'result') {
      assert.ok(example.responseTo, 'a response names its request');
      assert.ok(isResultOf(example.responseTo, parsed.result, true), JSON.stringify(parsed.result));
    } else {
      assert.equal(typeof parsed.code, 'number');
    }
  });
}

test('contract: every method and notification has an example', () => {
  const seen = new Set(EXAMPLES.flatMap((e) => [e.message.method, e.responseTo]));
  for (const method of [...Object.keys(REQUESTS), ...Object.keys(NOTIFICATIONS)]) {
    assert.ok(seen.has(method), method);
  }
});

const bad: Array<[string, unknown]> = [
  ['not JSON-RPC 2.0', { jsonrpc: '1.0', id: 1, result: null }],
  ['unknown notification', { jsonrpc: '2.0', method: 'run/shell', params: {} }],
  ['notification with an id', { jsonrpc: '2.0', id: 1, method: 'chat/text', params: { chatId: 1, delta: 'x' } }],
  ['text without delta', { jsonrpc: '2.0', method: 'chat/text', params: { chatId: 1 } }],
  ['event of an unknown kind', { jsonrpc: '2.0', method: 'chat/event', params: { chatId: 1, kind: 'x', step: 0, data: {} } }],
  [
    'approval without a command',
    { jsonrpc: '2.0', method: 'approval/requested', params: { chatId: 1, approvalId: 'a', kind: 'command', command: [], cwd: '/' } },
  ],
  ['error without a message', { jsonrpc: '2.0', id: 1, error: { code: -32600 } }],
  ['result without an id', { jsonrpc: '2.0', result: {} }],
];

for (const [name, message] of bad) {
  test(`the client rejects: ${name}`, () => {
    assert.equal(parseServerMessage(message), undefined);
  });
}

test('a newer server may add fields to a result', () => {
  const result = { cancelled: true, reason: 'new in protocol 1.1' };
  assert.equal(isResultOf('cancel', result), true);
  assert.equal(isResultOf('cancel', result, true), false);
});

test('a chat result\'s problems are optional, since older servers send none, and each is text', () => {
  const result = {
    success: true,
    response: 'Done.',
    cancelled: false,
    steps: 1,
    toolErrors: 0,
    filesWritten: [],
    changes: [],
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    elapsedSeconds: 1,
  };
  assert.ok(isResultOf('chat', result, true), 'an older server sends no problems');
  assert.ok(isResultOf('chat', { ...result, problems: ['a.py line 1: undefined name'] }, true));
  assert.ok(!isResultOf('chat', { ...result, problems: [42] }), 'each problem is text');
});

test("a chat's mode is ask or edit, and optional", () => {
  assert.ok(matches(REQUESTS.chat.params, { prompt: 'hi' }, true));
  assert.ok(matches(REQUESTS.chat.params, { prompt: 'hi', mode: 'ask' }, true));
  assert.ok(matches(REQUESTS.chat.params, { prompt: 'hi', mode: 'edit' }, true));
  assert.ok(!matches(REQUESTS.chat.params, { prompt: 'hi', mode: 'auto' }, true));
});
