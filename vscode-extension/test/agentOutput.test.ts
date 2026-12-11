// BUG-3: a failed run is shown as a failure, with a reason the user can act on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeFailure, parseAgentOutput } from '../src/lib/agentOutput';

test('a successful result', () => {
  const stdout = 'noise\n' + JSON.stringify({
    success: true,
    response: 'Done',
    steps: 2,
    files_written: ['hello.py', 7],
    usage: { input_tokens: 500, output_tokens: 60, total_tokens: 560 },
    elapsed_seconds: 34.3,
  });
  assert.deepEqual(parseAgentOutput(stdout), {
    success: true,
    response: 'Done',
    error: undefined,
    filesWritten: ['hello.py'],
    steps: 2,
    elapsedSeconds: 34.3,
    usage: { promptTokens: 500, completionTokens: 60, totalTokens: 560 },
  });
});

test('a failed result keeps its error', () => {
  const result = parseAgentOutput(JSON.stringify({ success: false, error: 'Cannot reach Ollama at http://x.' }));
  assert.equal(result?.success, false);
  assert.equal(result?.error, 'Cannot reach Ollama at http://x.');
});

test('output that is not a result', () => {
  for (const stdout of ['', 'Traceback ...', '[1, 2]', '{"response": "no success field"}']) {
    assert.equal(parseAgentOutput(stdout), undefined, stdout);
  }
});

const exit = { code: 1, signal: null, stderr: '', pythonPath: '/usr/bin/python3' };

test('a timeout says so, instead of "exited with code null"', () => {
  const message = describeFailure({ ...exit, code: null, signal: 'SIGKILL', timedOutAfterMs: 300_000 });
  assert.match(message, /did not finish within 300 seconds/);
});

test('a Python without the lca package gets setup instructions', () => {
  const message = describeFailure({ ...exit, stderr: "/usr/bin/python3: No module named lca\n" });
  assert.match(message, /\/usr\/bin\/python3 cannot run the agent/);
  assert.match(message, /uv sync/);
});

test('other exits', () => {
  assert.match(describeFailure({ ...exit, code: null, signal: 'SIGTERM' }), /signal SIGTERM/);
  assert.match(describeFailure(exit), /exited with code 1 without a result/);
});
