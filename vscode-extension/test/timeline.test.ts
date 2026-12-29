import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChatEventParams } from '../src/lib/protocol';
import { FIRST_ACTION, MAX_DETAIL_CHARS, Timeline } from '../src/lib/timeline';

const event = (kind: ChatEventParams['kind'], data: Record<string, unknown>, step = 1): ChatEventParams => ({
  chatId: 1,
  kind,
  step,
  data,
});

test('a run becomes a row per action and a current action', () => {
  const timeline = new Timeline();
  assert.equal(timeline.action, FIRST_ACTION, 'the request gate reads the request first');

  assert.deepEqual(timeline.apply(event('model_step', { seconds: 4.6, inputTokens: 300 }, 0)), { action: 'Thinking' });
  assert.deepEqual(timeline.apply(event('tool_call', { name: 'read_file', args: { file_path: 'src/a.py' } })), {
    step: { index: 0, step: { kind: 'read', label: 'Read src/a.py' } },
    action: 'Reading src/a.py',
  });
  const result = timeline.apply(event('tool_result', { name: 'read_file', ok: true, output: 'x = 1' }));
  assert.deepEqual(result, { step: { index: 0, step: { kind: 'read', label: 'Read src/a.py', detail: 'x = 1' } }, action: 'Thinking' });

  timeline.apply(event('model_step', { seconds: 9.5 }));
  timeline.apply(event('tool_call', { name: 'run_command', args: { program: 'pytest', arguments: ['-q'] } }, 2));
  timeline.apply(event('tool_result', { name: 'run_command', ok: false, output: 'Error: refused' }, 2));
  timeline.apply(event('tool_call', { name: 'list_directory', args: {} }, 3));
  assert.deepEqual(timeline.writing(), { action: 'Writing the answer' });
  assert.equal(timeline.writing(), undefined, 'no update when nothing changed');

  assert.deepEqual(
    timeline.steps.map((s) => [s.kind, s.label, Boolean(s.failed)]),
    [
      ['read', 'Read src/a.py', false],
      ['command', 'Run pytest -q', true],
      ['list', 'List .', false],
    ]
  );
  assert.equal(timeline.modelSteps, 1, 'the request gate is not a step');
  assert.deepEqual(timeline.timings.map((t) => [t.step, t.seconds, t.inputTokens]), [
    [0, 4.6, 300],
    [1, 9.5, undefined],
  ]);
});

test('retries and a shortened context are muted rows; an unknown tool keeps its name', () => {
  const timeline = new Timeline();
  timeline.apply(event('context_cut', { tokens: 3000, limit: 1500 }, 0));
  timeline.apply(event('invalid_reply', { reason: 'not JSON', reply: '{' }));
  timeline.apply(event('tool_call', { name: 'search', args: { query: 'x' } }));
  assert.deepEqual(
    timeline.steps.map((s) => [s.kind, s.label]),
    [
      ['context', 'Context shortened to fit (about 1500 of 3000 tokens)'],
      ['retry', 'Retried a malformed reply'],
      ['tool', 'search'],
    ]
  );
  assert.equal(timeline.apply(event('answer', { answer: 'done' })), undefined);
  assert.equal(timeline.apply(event('failure', { error: 'x' })), undefined);
});

test('a tool output is kept to the length the agent sends, and a stray result changes no row', () => {
  const timeline = new Timeline();
  assert.deepEqual(timeline.apply(event('tool_result', { name: 'read_file', ok: true, output: 'x' })), { action: 'Thinking' });
  timeline.apply(event('tool_call', { name: 'read_file', args: { file_path: 'big.txt' } }));
  timeline.apply(event('tool_result', { name: 'read_file', ok: true, output: 'y'.repeat(2000) }));
  assert.equal(timeline.steps[0].detail?.length, MAX_DETAIL_CHARS);
});

// ADR-0026: a command's row keeps the user's answer, and the header waits with the user.
test('an approved command waits in the header, then keeps its answer and what it printed', () => {
  const timeline = new Timeline();
  timeline.apply(event('tool_call', { name: 'run_command', args: { program: 'pytest', arguments: ['-q'] } }, 3));
  assert.equal(timeline.pendingStep, 3, 'the step that asked, for the dialog');
  assert.deepEqual(timeline.asking(), { action: 'Waiting for your approval to run pytest -q' });
  assert.deepEqual(timeline.answered(true), {
    step: { index: 0, step: { kind: 'command', label: 'Run pytest -q', approval: 'approved' } },
    action: 'Running pytest -q',
  });
  const output = "Command ['pytest', '-q'] succeeded:\n2 passed";
  timeline.apply(event('tool_result', { name: 'run_command', ok: true, output }, 3));
  assert.deepEqual(timeline.steps[0], { kind: 'command', label: 'Run pytest -q', approval: 'approved', detail: output });
  assert.equal(timeline.pendingStep, undefined, 'no call waits once its result is in');
});

test("a refused command is not marked failed, and the agent's error is not repeated", () => {
  const timeline = new Timeline();
  timeline.apply(event('tool_call', { name: 'run_command', args: { program: 'git', arguments: ['push'] } }));
  timeline.asking();
  assert.deepEqual(timeline.answered(false), {
    step: { index: 0, step: { kind: 'command', label: 'Run git push', approval: 'refused' } },
    action: 'Thinking',
  });
  timeline.apply(
    event('tool_result', { name: 'run_command', ok: false, output: "Error: the user did not approve running ['git', 'push']." })
  );
  assert.deepEqual(timeline.steps[0], { kind: 'command', label: 'Run git push', approval: 'refused' });
});

test('only a command still waiting for its result is asked about, or takes an answer', () => {
  const timeline = new Timeline();
  assert.equal(timeline.asking(), undefined, 'no call yet');
  timeline.apply(event('tool_call', { name: 'read_file', args: { file_path: 'a.py' } }));
  assert.equal(timeline.asking(), undefined, 'not a command');
  assert.equal(timeline.answered(true), undefined);
  assert.equal(timeline.steps[0].approval, undefined);

  // A run stopped while the dialog is open: the agent refuses the command, then the user answers.
  timeline.apply(event('tool_call', { name: 'run_command', args: { program: 'pytest' } }, 2));
  assert.ok(timeline.asking());
  timeline.apply(event('tool_result', { name: 'run_command', ok: false, output: "Error: the user did not approve running ['pytest']." }, 2));
  assert.equal(timeline.answered(true), undefined);
  assert.equal(timeline.steps[1].approval, undefined, 'the finished row is left as it is');
  assert.equal(timeline.steps[1].failed, true);
  assert.equal(timeline.action, 'Thinking');
});
