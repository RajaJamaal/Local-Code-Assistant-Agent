// ADR-0026 in a real VS Code: the command dialog names the step and the
// request that asked, and the run's timeline keeps the user's answer.
import * as assert from 'assert';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { TimelineStep } from '../../src/lib/timeline';
import { QueryResult } from '../../src/lib/types';
import { test } from './harness';
import { answering } from './helpers';

const PROMPT = 'Check which git is installed';

/** The mock model's replies for these tests: run one command, then answer. */
const COMMAND_SCRIPT = [
  { action: 'run_command', program: 'git', arguments: ['--version'] },
  { action: 'final_answer', answer: 'Checked git.' },
];

/**
 * Runs `work` with commands allowed and the mock model playing
 * {@link COMMAND_SCRIPT}, then puts back the setting and the other tests'
 * script. The agent reads its script at each request, and restarts when the
 * setting changes.
 */
async function withCommandScript<T>(work: () => Promise<T>): Promise<T> {
  const scriptPath = process.env.LCA_MOCK_SCRIPT;
  assert.ok(scriptPath, 'runTests.ts gives the mock model a script');
  const original = fs.readFileSync(scriptPath, 'utf8');
  const config = vscode.workspace.getConfiguration('localCodeAssistant');
  fs.writeFileSync(scriptPath, JSON.stringify(COMMAND_SCRIPT));
  await config.update('allowCommands', true, vscode.ConfigurationTarget.Global);
  try {
    return await work();
  } finally {
    await config.update('allowCommands', undefined, vscode.ConfigurationTarget.Global);
    fs.writeFileSync(scriptPath, original);
  }
}

function commandRow(result: QueryResult | undefined): TimelineStep {
  assert.ok(result, 'the request was answered');
  const rows = (result.timeline ?? []).filter((step) => step.kind === 'command');
  assert.strictEqual(rows.length, 1, 'one command row');
  return rows[0];
}

test('the command dialog names the step and the request, and the row keeps Run and the output', async () => {
  const { result, asked, details } = await withCommandScript(() =>
    answering('Run', async () => vscode.commands.executeCommand<QueryResult | undefined>('localCodeAssistant.runQuery', PROMPT))
  );
  assert.deepStrictEqual(asked, ['The Local Code Assistant wants to run a command.']);
  assert.strictEqual(details.length, 1);
  assert.ok(details[0].startsWith('git --version\n\n'), details[0]);
  assert.ok(details[0].includes(`\nRequested at step 1 of "${PROMPT}"\nIn: `), details[0]);
  const row = commandRow(result);
  assert.strictEqual(row.label, 'Run git --version');
  assert.strictEqual(row.approval, 'approved');
  assert.strictEqual(row.failed, undefined);
  assert.match(row.detail ?? '', /^Command \['git', '--version'\] succeeded:\ngit version /);
});

test('a refused command is kept in the timeline as refused, not as failed', async () => {
  const { result, asked } = await withCommandScript(() =>
    answering(undefined, async () => vscode.commands.executeCommand<QueryResult | undefined>('localCodeAssistant.runQuery', PROMPT))
  );
  assert.strictEqual(asked.length, 1);
  const row = commandRow(result);
  assert.strictEqual(row.approval, 'refused');
  assert.strictEqual(row.failed, undefined);
  assert.strictEqual(row.detail, undefined, "the agent's error is not repeated");
  assert.strictEqual(result?.response, 'Checked git.');
});
