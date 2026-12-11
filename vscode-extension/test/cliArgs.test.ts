// PERF-3: the context is sent over stdin, never as a command-line argument.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCliArgs } from '../src/lib/cliArgs';

const base = { cliPath: '/r/cli.py', backend: 'langgraph', model: 'phi4-mini:3.8b' };

test('the context is never an argument; the CLI reads it from stdin', () => {
  const args = buildCliArgs({ ...base, temperature: 0.2, query: 'Explain' });
  assert.ok(args.includes('--context-stdin'));
  assert.ok(!args.includes('--context'));
  assert.deepEqual(args.slice(-2), ['--', 'Explain']);
  assert.deepEqual(args.slice(args.indexOf('--temperature'), args.indexOf('--temperature') + 2), ['--temperature', '0.2']);
});

test('a prompt that looks like an option stays the prompt', () => {
  const args = buildCliArgs({ ...base, query: '--help' });
  assert.deepEqual(args.slice(-2), ['--', '--help']);
});
