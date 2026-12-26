// ADR-0006 in a real VS Code: nothing is written before Apply, Apply undoes
// with Ctrl+Z, Reject leaves the file alone, and edits made meanwhile are
// not overwritten unasked.
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { QueryResult } from '../../src/lib/types';
import { test } from './harness';

const EXTENSION_ID = 'local-dev.local-code-assistant';

function workspaceRoot(): string {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, 'the test workspace is open');
  return folder.uri.fsPath;
}

function file(relative: string): string {
  return path.join(workspaceRoot(), relative);
}

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`timed out waiting until ${what}`);
}

/**
 * Resets the workspace through VS Code's file service, waits until any
 * document VS Code still holds has caught up, then asks the agent (the
 * scripted mock) for its changes.
 */
async function propose(): Promise<QueryResult> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.workspace.fs.writeFile(vscode.Uri.file(file('a.py')), Buffer.from('x = 1\n'));
  if (fs.existsSync(file('pkg'))) await vscode.workspace.fs.delete(vscode.Uri.file(file('pkg')), { recursive: true });
  await until(
    () =>
      vscode.workspace.textDocuments
        .filter((doc) => doc.uri.fsPath === fs.realpathSync(file('a.py')))
        .every((doc) => doc.getText() === 'x = 1\n'),
    'a.py is reset in VS Code'
  );
  const result = await vscode.commands.executeCommand<QueryResult | undefined>(
    'localCodeAssistant.runQuery',
    'Change a.py and add pkg/new.py'
  );
  assert.ok(result, 'the request finished');
  return result;
}

function changeId(result: QueryResult, relative: string): string {
  const change = result.changes?.find((c) => c.path === relative);
  assert.ok(change, `a change to ${relative} was proposed`);
  return change.id;
}

/** Replaces a `vscode.window` function for one test, so modal dialogs answer themselves. */
async function answering<T>(answer: string | undefined, work: () => Promise<T>): Promise<{ result: T; asked: string[] }> {
  const window = vscode.window as unknown as Record<string, unknown>;
  const original = window.showWarningMessage;
  const asked: string[] = [];
  window.showWarningMessage = async (message: string) => {
    asked.push(message);
    return answer;
  };
  try {
    return { result: await work(), asked };
  } finally {
    window.showWarningMessage = original;
  }
}

test('the extension activates in the test workspace', async () => {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, 'the extension is installed');
  await extension.activate();
  const commands = await vscode.commands.getCommands(true);
  for (const command of ['runQuery', 'applyChange', 'rejectChange', 'applyAllChanges', 'rejectAllChanges']) {
    assert.ok(commands.includes(`localCodeAssistant.${command}`), command);
  }
});

test('proposed changes are not written before Apply', async () => {
  const result = await propose();
  assert.deepStrictEqual(
    result.changes?.map((c) => [c.path, c.isNew, c.status]),
    [
      ['a.py', false, 'pending'],
      ['pkg/new.py', true, 'pending'],
    ]
  );
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 1\n');
  assert.strictEqual(fs.existsSync(file('pkg')), false);
});

test('Apply writes the change, and Ctrl+Z undoes it', async () => {
  const result = await propose();
  const applied = await vscode.commands.executeCommand<boolean>('localCodeAssistant.applyChange', changeId(result, 'a.py'));
  assert.strictEqual(applied, true);
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 2\n', 'applied and saved');

  const editor = await vscode.window.showTextDocument(vscode.Uri.file(file('a.py')));
  await vscode.commands.executeCommand('undo');
  assert.strictEqual(editor.document.getText(), 'x = 1\n', 'undo restores the old text');
});

test('Apply creates a new file in a new folder', async () => {
  const result = await propose();
  assert.strictEqual(
    await vscode.commands.executeCommand<boolean>('localCodeAssistant.applyChange', changeId(result, 'pkg/new.py')),
    true
  );
  assert.strictEqual(fs.readFileSync(file('pkg/new.py'), 'utf8'), 'from a import y\n');
});

test('Apply all names the problems the changes leave, and applies only when asked to anyway', async () => {
  const result = await propose();
  assert.deepStrictEqual(result.problems, [
    'pkg/new.py line 1: imports y from a, which does not define y; the line is `from a import y`',
  ]);
  const declined = await answering(undefined, () =>
    Promise.resolve(vscode.commands.executeCommand('localCodeAssistant.applyAllChanges', result.changeSetId))
  );
  assert.deepStrictEqual(declined.asked, ['1 problem remains in the changed code.']);
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 1\n', 'nothing is applied');
  assert.strictEqual(fs.existsSync(file('pkg')), false);

  await answering('Apply All Anyway', () =>
    Promise.resolve(vscode.commands.executeCommand('localCodeAssistant.applyAllChanges', result.changeSetId))
  );
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 2\n');
  assert.strictEqual(fs.readFileSync(file('pkg/new.py'), 'utf8'), 'from a import y\n');
});

test('Reject leaves the files alone', async () => {
  const result = await propose();
  await vscode.commands.executeCommand('localCodeAssistant.rejectAllChanges', result.changeSetId);
  assert.strictEqual(
    await vscode.commands.executeCommand<boolean>('localCodeAssistant.applyChange', changeId(result, 'a.py')),
    false,
    'a rejected change cannot be applied'
  );
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 1\n');
  assert.strictEqual(fs.existsSync(file('pkg')), false);
});

test('unsaved edits made since the agent read the file are not overwritten without asking', async () => {
  const result = await propose();
  const id = changeId(result, 'a.py');
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(file('a.py')));
  await editor.edit((edit) => edit.insert(new vscode.Position(1, 0), '# my unsaved line\n'));

  const declined = await answering(undefined, () =>
    Promise.resolve(vscode.commands.executeCommand<boolean>('localCodeAssistant.applyChange', id))
  );
  assert.strictEqual(declined.result, false);
  assert.match(declined.asked[0], /a\.py has changed since the assistant read it/);
  assert.strictEqual(editor.document.getText(), 'x = 1\n# my unsaved line\n', 'the unsaved edit is kept');

  const accepted = await answering('Apply', () =>
    Promise.resolve(vscode.commands.executeCommand<boolean>('localCodeAssistant.applyChange', id))
  );
  assert.strictEqual(accepted.result, true);
  assert.strictEqual(editor.document.getText(), 'x = 2\n');
});

test('the diff editor shows the file and the proposal', async () => {
  const result = await propose();
  const id = changeId(result, 'a.py');
  await vscode.commands.executeCommand('localCodeAssistant.reviewChange', id);
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  assert.ok(tab?.input instanceof vscode.TabInputTextDiff, 'a diff editor is open');
  const input = tab.input as vscode.TabInputTextDiff;
  assert.strictEqual(input.original.fsPath, fs.realpathSync(file('a.py')));
  assert.strictEqual(input.modified.scheme, 'lca-proposed');
  const proposed = await vscode.workspace.openTextDocument(input.modified);
  assert.strictEqual(proposed.getText(), 'x = 2\n');

  await vscode.commands.executeCommand('localCodeAssistant.applyChange', input.modified);
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 2\n', 'Apply in the title bar acts on the open diff');
  const stillOpen = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .some((t) => t.input instanceof vscode.TabInputTextDiff && t.input.modified.toString() === input.modified.toString());
  assert.strictEqual(stillOpen, false, 'the diff closes once applied');
});
