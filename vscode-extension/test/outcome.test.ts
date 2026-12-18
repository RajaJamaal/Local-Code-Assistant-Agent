import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyFailure, outcomeAnnouncement, outcomeButtons, outcomeHint, outcomeTitle } from '../src/lib/outcome';

test("the agent's code decides the kind; without one, the message does", () => {
  assert.equal(classifyFailure('anything', 'model_missing'), 'model_missing');
  assert.equal(classifyFailure('Stopped by the user.', 'a_code_from_a_newer_agent'), 'stopped', 'an unknown code falls back to the text');
  const fallbacks: [string, string][] = [
    ['Cannot reach Ollama at http://127.0.0.1:11434. Start Ollama.', 'ollama_unreachable'],
    ["Ollama has no model named 'x'. Install it.", 'model_missing'],
    ['Could not start /nonexistent/python3: spawn ENOENT. Check localCodeAssistant.pythonPath.', 'python_missing'],
    ['/usr/bin/python3 cannot run the agent because the lca package is not installed for it.', 'python_missing'],
    ['Stopped after 10 steps without a final answer.', 'step_limit'],
    ['Stopped after 3 failed actions. The last: Error.', 'tool_errors'],
    ['Stopped by the user.', 'stopped'],
    ['The model call failed: RuntimeError: boom', 'unknown'],
  ];
  for (const [message, kind] of fallbacks) assert.equal(classifyFailure(message), kind, message);
});

test('each kind offers its next step, the most useful first', () => {
  const first = (kind: Parameters<typeof outcomeButtons>[0]) => outcomeButtons(kind).map((b) => b.label);
  assert.deepEqual(first('ollama_unreachable'), ['Check again', 'Run again']);
  assert.deepEqual(first('model_missing'), ['Choose a model', 'Run again']);
  assert.deepEqual(first('python_missing'), ['Open setting']);
  assert.deepEqual(first('step_limit'), ['Run again', 'Edit prompt']);
  assert.deepEqual(first('stopped'), ['Run again', 'Edit prompt']);
  assert.deepEqual(first('unknown'), ['Show output', 'Run again']);
  assert.match(outcomeHint('step_limit') ?? '', /narrower request/);
  assert.equal(outcomeHint('ollama_unreachable'), undefined);
});

test('titles and announcements say how the run ended', () => {
  assert.equal(outcomeTitle('stopped', 1), 'Stopped after 1 step');
  assert.equal(outcomeTitle('failed', 0), 'Failed');
  assert.equal(outcomeAnnouncement('answered', undefined, 0), 'Answer ready');
  assert.equal(outcomeAnnouncement('answered', undefined, 2), 'Answer ready: 2 changes proposed');
  assert.equal(outcomeAnnouncement('stopped', undefined, 0), 'Stopped');
  assert.equal(
    outcomeAnnouncement('failed', 'Cannot reach Ollama at http://127.0.0.1:11434. Start Ollama (for example `sudo systemctl start ollama`).', 0),
    'Failed: Cannot reach Ollama at http://127.0.0.1:11434.'
  );
});
