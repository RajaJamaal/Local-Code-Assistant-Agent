// ADR-0027 in a real VS Code: tool calling and the temperature are settings,
// and Clear history is a command in the view's title bar. ADR-0028: the
// selection and files are added to the composer on purpose, and a request
// asks before the agent reads files whose changes are not saved.
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { QueryResult } from '../../src/lib/types';
import { test } from './harness';
import { A_PY, answering, file, resetWorkspace, withMockScript, withSetting } from './helpers';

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

/** Opens a.py with `range` selected. */
async function selectInA(range: vscode.Range): Promise<vscode.TextEditor> {
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(file('a.py')));
  editor.selection = new vscode.Selection(range.start, range.end);
  return editor;
}

test('Add Selection names the lines it copies; Run Query sends no selection', async () => {
  await resetWorkspace();
  await selectInA(new vscode.Range(0, 0, 1, 0));
  const label = await vscode.commands.executeCommand<string | undefined>('localCodeAssistant.addSelection');
  assert.strictEqual(label, 'a.py#1', 'a whole line ends at the start of the next, which is not selected');

  const result = await withMockScript(ANSWER_ONLY, async () => ask('What does this do?'));
  assert.ok(result, 'the request was answered');
  assert.strictEqual(result.selection, undefined, 'only a request from the composer, with its chip, takes the selection');

  await selectInA(new vscode.Range(0, 0, 0, 0));
  const none = await answering(undefined, async () => vscode.commands.executeCommand<string | undefined>('localCodeAssistant.addSelection'));
  assert.strictEqual(none.result, undefined);
  assert.deepStrictEqual(none.asked, ['Select code in an editor first, then add it to the request.']);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
});

test('Add to Local Code Assistant takes files and folders in the workspace only', async () => {
  await resetWorkspace();
  const a = vscode.Uri.file(file('a.py'));
  const added = await vscode.commands.executeCommand<string[]>('localCodeAssistant.addFile', a, [a]);
  assert.deepStrictEqual(added, ['@a.py']);

  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lca-outside-')), 'b.py');
  fs.writeFileSync(outside, 'y = 2\n');
  const refused = await answering(undefined, async () =>
    vscode.commands.executeCommand<string[]>('localCodeAssistant.addFile', vscode.Uri.file(outside))
  );
  assert.deepStrictEqual(refused.result, []);
  assert.match(refused.asked[0] ?? '', /^Only files and folders in the workspace can be added/);
});

test('a request asks first when files it reads have unsaved changes', async () => {
  await resetWorkspace();
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file('a.py')));
  const edit = new vscode.WorkspaceEdit();
  edit.insert(document.uri, new vscode.Position(1, 0), 'y = 2\n');
  assert.ok(await vscode.workspace.applyEdit(edit));
  assert.ok(document.isDirty);

  const cancelled = await withMockScript(ANSWER_ONLY, () => answering(undefined, async () => ask('What is in a.py?')));
  assert.strictEqual(cancelled.result, undefined, 'no answer, no request');
  assert.deepStrictEqual(cancelled.asked, [
    'a.py has changes that are not saved. The agent reads files from disk, so it would not see them.',
  ]);

  const unsaved = await withMockScript(ANSWER_ONLY, () => answering('Run Without Saving', async () => ask('What is in a.py?')));
  assert.ok(unsaved.result, 'the request ran');
  assert.ok(document.isDirty, 'and the file stays unsaved');

  const saved = await withMockScript(ANSWER_ONLY, () => answering('Save and Run', async () => ask('What is in a.py?')));
  assert.ok(saved.result, 'the request ran');
  assert.strictEqual(document.isDirty, false);
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), `${A_PY}y = 2\n`, 'after the file was saved');
  await resetWorkspace();
});
