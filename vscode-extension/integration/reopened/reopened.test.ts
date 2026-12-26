// ADR-0023 in a real VS Code: the first session closed the window with a proposal waiting
// (the last test in suite/review.test.ts). In this session it still waits, its problem is
// still known, and Apply writes it.
import * as assert from 'assert';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { QueryResult } from '../../src/lib/types';
import { test } from '../suite/harness';
import { answering, changeId, EXTENSION_ID, file } from '../suite/helpers';

function handedOver(): QueryResult {
  const handoff = process.env.LCA_INTEGRATION_HANDOFF;
  assert.ok(handoff && fs.existsSync(handoff), 'the first session left its proposal');
  return JSON.parse(fs.readFileSync(handoff, 'utf8')) as QueryResult;
}

test('a proposal waiting when the window closed still waits, and applies, after it opens again', async () => {
  const result = handedOver();
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, 'the extension is installed');
  await extension.activate();
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 1\n', 'nothing was applied in between');
  assert.strictEqual(fs.existsSync(file('pkg')), false);

  const id = changeId(result, 'a.py');
  await vscode.commands.executeCommand('localCodeAssistant.reviewChange', id);
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  assert.ok(tab?.input instanceof vscode.TabInputTextDiff, 'its diff opens');
  const proposed = await vscode.workspace.openTextDocument((tab.input as vscode.TabInputTextDiff).modified);
  assert.strictEqual(proposed.getText(), 'x = 2\n', 'the diff shows the proposal');

  assert.strictEqual(await vscode.commands.executeCommand<boolean>('localCodeAssistant.applyChange', id), true);
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 2\n');

  const declined = await answering(undefined, () =>
    Promise.resolve(vscode.commands.executeCommand('localCodeAssistant.applyAllChanges', result.changeSetId))
  );
  assert.deepStrictEqual(declined.asked, ['1 problem remains in the changed code.'], 'its problem is still known');
  await answering('Apply Anyway', () =>
    Promise.resolve(vscode.commands.executeCommand('localCodeAssistant.applyAllChanges', result.changeSetId))
  );
  assert.strictEqual(fs.readFileSync(file('pkg/new.py'), 'utf8'), 'from a import y\n');
});
