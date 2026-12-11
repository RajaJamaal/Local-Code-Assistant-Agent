// PERF-3: the context is sent over stdin, never as a command-line argument.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAgentArgs } from '../src/lib/cliArgs';

const base = { model: 'phi4-mini:3.8b', strategy: 'constrained' };

test('runs the lca module; the context is read from stdin, never an argument', () => {
  const args = buildAgentArgs({ ...base, temperature: 0.2, query: 'Explain' });
  assert.deepEqual(args.slice(0, 5), ['-m', 'lca', 'run', '--json', '--context-stdin']);
  assert.ok(!args.includes('--context'));
  assert.deepEqual(args.slice(-2), ['--', 'Explain']);
  const at = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(at('--model'), 'phi4-mini:3.8b');
  assert.equal(at('--strategy'), 'constrained');
  assert.equal(at('--temperature'), '0.2');
});

test('a prompt that looks like an option stays the prompt', () => {
  const args = buildAgentArgs({ ...base, query: '--help' });
  assert.deepEqual(args.slice(-2), ['--', '--help']);
  assert.ok(!args.includes('--temperature'));
});
