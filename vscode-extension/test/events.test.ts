import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeEvent } from '../src/lib/events';
import { ChatEventParams } from '../src/lib/protocol';

const event = (kind: ChatEventParams['kind'], data: Record<string, unknown>, step = 2): ChatEventParams => ({
  chatId: 1,
  kind,
  step,
  data,
});

test('each kind of event reads as one line', () => {
  assert.equal(describeEvent(event('model_step', { seconds: 9.5 })), 'Step 2: the model replied in 9.5 s');
  assert.equal(describeEvent(event('model_step', { seconds: 4.6 }, 0)), 'Read the request in 4.6 s');
  assert.equal(describeEvent(event('tool_call', { name: 'read_file', args: { file_path: 'src/a.py' } })), 'Step 2: read_file src/a.py');
  assert.equal(
    describeEvent(event('tool_call', { name: 'run_command', args: { program: 'pytest', arguments: ['-q', 'tests'] } })),
    'Step 2: run_command pytest -q tests'
  );
  assert.equal(describeEvent(event('tool_result', { name: 'write_file', ok: false })), 'Step 2: write_file failed');
  assert.equal(describeEvent(event('tool_result', { name: 'write_file', ok: true })), undefined);
  assert.equal(describeEvent(event('context_cut', { tokens: 3000, limit: 1024 }, 0)), 'Context cut to about 1024 tokens (it had about 3000)');
  assert.equal(describeEvent(event('failure', { error: 'Stopped by the user.', cancelled: true })), 'Stopped');
  assert.equal(describeEvent(event('answer', { answer: 'x' })), undefined);
});

test('long or multi-line arguments are shortened to one line', () => {
  const line = describeEvent(event('tool_call', { name: 'write_file', args: { file_path: 'a\n'.repeat(100) } }));
  assert.ok(line && !line.includes('\n') && line.length < 90, line);
});
