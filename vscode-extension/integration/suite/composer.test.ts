// ADR-0027 in a real VS Code: tool calling and the temperature are settings,
// and Clear history is a command in the view's title bar.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { QueryResult } from '../../src/lib/types';
import { test } from './harness';
import { answering, withMockScript, withSetting } from './helpers';

/** A reply that answers at once and proposes nothing, so no change is left waiting. */
const ANSWER_ONLY = [{ action: 'final_answer', answer: 'Nothing to change.' }];

function ask(prompt: string): Thenable<QueryResult | undefined> {
  return vscode.commands.executeCommand<QueryResult | undefined>('localCodeAssistant.runQuery', prompt);
}

test('a request uses the temperature and tool-calling settings', async () => {
  const result = await withMockScript(ANSWER_ONLY, () => withSetting('temperature', 0.3, async () => ask('What is in a.py?')));
  assert.ok(result, 'the request was answered');
  assert.strictEqual(result.temperature, 0.3);
  assert.strictEqual(result.strategy, 'constrained');

  const after = await withMockScript(ANSWER_ONLY, async () => ask('What is in a.py?'));
  assert.strictEqual(after?.temperature, 0.1, 'the default, which the evaluation measures');
});

test('Clear History asks first, then clears; with nothing left, it does not ask', async () => {
  const kept = await answering(undefined, async () => vscode.commands.executeCommand<boolean>('localCodeAssistant.clearHistory'));
  assert.strictEqual(kept.result, false, 'nothing is cleared without Clear');
  assert.strictEqual(kept.asked.length, 1);
  assert.match(kept.asked[0], /^Clear all \d+ answers from the history\?$/);

  const cleared = await answering('Clear', async () => vscode.commands.executeCommand<boolean>('localCodeAssistant.clearHistory'));
  assert.strictEqual(cleared.result, true);

  const empty = await answering('Clear', async () => vscode.commands.executeCommand<boolean>('localCodeAssistant.clearHistory'));
  assert.strictEqual(empty.result, false);
  assert.deepStrictEqual(empty.asked, [], 'an empty history is not asked about');
});
