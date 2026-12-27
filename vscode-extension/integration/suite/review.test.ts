// ADR-0006 in a real VS Code: nothing is written before Apply, Apply undoes
// with Ctrl+Z, Reject leaves the file alone, and edits made meanwhile are
// not overwritten unasked.
import * as assert from 'assert';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { QueryResult } from '../../src/lib/types';
import { test } from './harness';
import { A_PY, answering, changeId, EXTENSION_ID, file, resetWorkspace } from './helpers';

/** Resets the workspace, then asks the agent (the scripted mock) for its changes. */
async function propose(): Promise<QueryResult> {
  await resetWorkspace();
  const result = await vscode.commands.executeCommand<QueryResult | undefined>(
    'localCodeAssistant.runQuery',
    'Change a.py and add pkg/new.py'
  );
  assert.ok(result, 'the request finished');
  return result;
}

/**
 * Runs `work` with a.py read-only on disk, so that VS Code cannot save it. The editor can
 * still change it: VS Code opens such a file read-only only if `files.readonlyFromPermissions`
 * is set.
 */
async function withReadOnlyA<T>(work: () => Thenable<T>): Promise<T> {
  assert.notStrictEqual(process.getuid?.(), 0, 'root can write a read-only file, so this cannot run as root');
  fs.chmodSync(file('a.py'), 0o444);
  try {
    return await work();
  } finally {
    fs.chmodSync(file('a.py'), 0o644);
  }
}

/** The document VS Code holds for a.py. */
function documentOfA(): vscode.TextDocument {
  const document = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === file('a.py'));
  assert.ok(document, 'VS Code holds a document for a.py');
  return document;
}

test('the extension activates in the test workspace', async () => {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, 'the extension is installed');
  await extension.activate();
  const commands = await vscode.commands.getCommands(true);
  const expected = ['runQuery', 'setMode', 'applyChange', 'rejectChange', 'applyAllChanges', 'rejectAllChanges', 'undoApply', 'nextChange'];
  for (const command of expected) {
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

/** The proposal shown by the active diff editor. */
function activeProposal(): string {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  assert.ok(tab?.input instanceof vscode.TabInputTextDiff, 'a diff editor is open');
  const modified = (tab.input as vscode.TabInputTextDiff).modified;
  assert.strictEqual(modified.scheme, 'lca-proposed');
  return modified.path;
}

test('Next proposed file goes through the set in the diff editor, and says when none is left', async () => {
  const result = await propose();
  const id = changeId(result, 'a.py');
  await vscode.commands.executeCommand('localCodeAssistant.reviewChange', id);
  assert.match(activeProposal(), /\/a\.py$/);
  await vscode.commands.executeCommand('localCodeAssistant.nextChange');
  assert.match(activeProposal(), /\/pkg\/new\.py$/, 'the next file of the set');
  await vscode.commands.executeCommand('localCodeAssistant.nextChange');
  assert.match(activeProposal(), /\/a\.py$/, 'round to the first again');

  await vscode.commands.executeCommand('localCodeAssistant.applyChange', id);
  await vscode.commands.executeCommand('localCodeAssistant.reviewChange', changeId(result, 'pkg/new.py'));
  const window = vscode.window as unknown as Record<string, unknown>;
  const original = window.showInformationMessage;
  const told: string[] = [];
  window.showInformationMessage = async (message: string) => {
    told.push(message);
    return undefined;
  };
  try {
    await vscode.commands.executeCommand('localCodeAssistant.nextChange');
  } finally {
    window.showInformationMessage = original;
  }
  assert.deepStrictEqual(told, ['No other file in this change set waits for review.']);
  assert.match(activeProposal(), /\/pkg\/new\.py$/, 'it stays on the last one');
});

test('Undo apply restores the files of a set as they were, and the changes wait again', async () => {
  const result = await propose();
  await answering('Apply All Anyway', () =>
    Promise.resolve(vscode.commands.executeCommand('localCodeAssistant.applyAllChanges', result.changeSetId))
  );
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 2\n');
  assert.strictEqual(fs.existsSync(file('pkg/new.py')), true);

  const undone = await vscode.commands.executeCommand<number>('localCodeAssistant.undoApply', result.changeSetId);
  assert.strictEqual(undone, 2);
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 1\n', 'the edited file is restored and saved');
  assert.strictEqual(fs.existsSync(file('pkg/new.py')), false, 'the created file is deleted');
  assert.strictEqual(
    await vscode.commands.executeCommand<boolean>('localCodeAssistant.applyChange', changeId(result, 'a.py')),
    true,
    'the change waits for review again'
  );
});

test('Undo apply asks before it replaces edits made since Apply', async () => {
  const result = await propose();
  const id = changeId(result, 'a.py');
  assert.strictEqual(await vscode.commands.executeCommand<boolean>('localCodeAssistant.applyChange', id), true);
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(file('a.py')));
  await editor.edit((edit) => edit.insert(new vscode.Position(1, 0), '# my unsaved line\n'));

  const declined = await answering(undefined, () =>
    Promise.resolve(vscode.commands.executeCommand<number>('localCodeAssistant.undoApply', result.changeSetId))
  );
  assert.strictEqual(declined.result, 0);
  assert.match(declined.asked[0], /a\.py has changed since the change was applied/);
  assert.strictEqual(editor.document.getText(), 'x = 2\n# my unsaved line\n', 'the edit is kept');

  const accepted = await answering('Undo Anyway', () =>
    Promise.resolve(vscode.commands.executeCommand<number>('localCodeAssistant.undoApply', result.changeSetId))
  );
  assert.strictEqual(accepted.result, 1);
  assert.strictEqual(editor.document.getText(), 'x = 1\n');
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 1\n');
});

// ADR-0025
test('a change VS Code cannot save stays applied in the editor, and a warning says so', async () => {
  const result = await propose();
  const { result: applied, asked } = await answering(undefined, () =>
    withReadOnlyA(() => vscode.commands.executeCommand<boolean>('localCodeAssistant.applyChange', changeId(result, 'a.py')))
  );
  assert.strictEqual(applied, true, 'Apply reports the change applied');
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), A_PY, 'the disk keeps the old text');
  assert.strictEqual(documentOfA().getText(), 'x = 2\n', 'the editor holds the change');
  assert.strictEqual(documentOfA().isDirty, true, 'unsaved');
  assert.deepStrictEqual(asked, [
    'The change is applied, but VS Code did not save a.py. The agent reads files from disk, so save it before your next request.',
  ]);
  assert.strictEqual(
    await vscode.commands.executeCommand<number>('localCodeAssistant.undoApply', result.changeSetId),
    1,
    'the change counts as applied, so Undo apply takes it back'
  );
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), A_PY);
});

// ADR-0025
test('Apply all names the files VS Code cannot save in one warning, and applies the rest', async () => {
  const result = await propose();
  const { asked } = await answering('Apply All Anyway', () =>
    withReadOnlyA(() => vscode.commands.executeCommand('localCodeAssistant.applyAllChanges', result.changeSetId))
  );
  assert.strictEqual(fs.readFileSync(file('pkg/new.py'), 'utf8'), 'from a import y\n', 'the other change is saved');
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), A_PY, 'the disk keeps the old text');
  assert.strictEqual(documentOfA().getText(), 'x = 2\n', 'the editor holds the change');
  assert.strictEqual(asked.length, 2, 'the problems, then the files not saved');
  assert.strictEqual(
    asked[1],
    'Applied 2 of 2 changes, but VS Code did not save a.py. The agent reads files from disk, so save it before your next request.'
  );
});

// ADR-0025
test('Undo apply restores a file VS Code cannot save in the editor, and a warning says so', async () => {
  const result = await propose();
  assert.strictEqual(
    await vscode.commands.executeCommand<boolean>('localCodeAssistant.applyChange', changeId(result, 'a.py')),
    true
  );
  const { result: undone, asked } = await answering(undefined, () =>
    withReadOnlyA(() => vscode.commands.executeCommand<number>('localCodeAssistant.undoApply', result.changeSetId))
  );
  assert.strictEqual(undone, 1, 'Undo apply reports the change undone');
  assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 2\n', 'the disk keeps the change');
  assert.strictEqual(documentOfA().getText(), A_PY, 'the editor holds the restored text');
  assert.strictEqual(documentOfA().isDirty, true, 'unsaved');
  assert.deepStrictEqual(asked, [
    'The change is undone, but VS Code did not save a.py. The agent reads files from disk, so save it before your next request.',
  ]);
});

// The last test of the first session: the window closes with this proposal waiting, and
// integration/reopened checks it in the next session (ADR-0023).
test('a proposal still waiting when the window closes is handed to the next session', async () => {
  const result = await propose();
  const handoff = process.env.LCA_INTEGRATION_HANDOFF;
  assert.ok(handoff, 'runTests.ts names the file for the next session');
  fs.writeFileSync(handoff, JSON.stringify(result));
});
