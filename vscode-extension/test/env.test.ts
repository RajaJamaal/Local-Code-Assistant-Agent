import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expandEnv } from '../src/lib/env';

test('expands ${env:NAME|fallback}', () => {
  assert.equal(expandEnv('${env:PY|python3}', 'x', { PY: '/v/bin/python' }), '/v/bin/python');
  assert.equal(expandEnv('${env:PY|python3}', 'x', {}), 'python3');
  assert.equal(expandEnv('${env:PY|python3}', 'x', { PY: '  ' }), 'python3');
  assert.equal(expandEnv('${env:PY}', 'fallback', {}), 'fallback');
  assert.equal(expandEnv('', 'fallback', {}), 'fallback');
  assert.equal(expandEnv('/usr/bin/python3', 'x', {}), '/usr/bin/python3');
  assert.equal(expandEnv('${env:CLI|scripts/cli/langgraph_agent.py}', 'x', {}), 'scripts/cli/langgraph_agent.py');
});
