/** Helpers shared by the integration tests of both sessions. */

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { QueryResult } from '../../src/lib/types';

export const EXTENSION_ID = 'local-dev.local-code-assistant';

export function workspaceRoot(): string {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, 'the test workspace is open');
  return folder.uri.fsPath;
}

/** A path in the test workspace. */
export function file(relative: string): string {
  return path.join(workspaceRoot(), relative);
}

/** What a.py holds before the agent's scripted reply changes it. */
export const A_PY = 'x = 1\n';

/**
 * Puts the workspace back as the agent's script expects it: a.py holds
 * {@link A_PY}, and there is no pkg folder.
 *
 * The reset first reloads a.py from the disk (File: Revert File), so that the
 * document VS Code holds for it shows what the disk holds and VS Code's record
 * of the file on disk is up to date. Only then does it close the editors.
 * Closing an editor with unsaved changes, as an earlier test can leave it,
 * does not reload it in VS Code 1.85: the integration tests answer the
 * question "Save changes?" with "Don't Save", and Close All then drops the
 * unsaved mark but keeps the text.
 *
 * It then changes a.py through that document and saves it, as Apply does. A
 * write to the disk behind VS Code's back would reach the document only when
 * the file watcher reports it. Until then VS Code's record of the file would
 * be out of date, and VS Code refuses a save from such a document as "File
 * Modified Since" if the file's size changed: it compares the file's time and
 * size on disk with that record, not with the text.
 */
export async function resetWorkspace(): Promise<void> {
  const a = vscode.Uri.file(file('a.py'));
  if (!fs.existsSync(a.fsPath)) await vscode.workspace.fs.writeFile(a, Buffer.from(A_PY));
  await vscode.window.showTextDocument(a);
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  const document = await vscode.workspace.openTextDocument(a);
  if (document.getText() !== A_PY) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), A_PY);
    assert.ok(await vscode.workspace.applyEdit(edit), 'a.py is reset in VS Code');
  }
  if (document.isDirty) assert.ok(await document.save(), 'VS Code saves a.py');
  assert.strictEqual(fs.readFileSync(a.fsPath, 'utf8'), A_PY, 'a.py is reset on disk');
  if (fs.existsSync(file('pkg'))) await vscode.workspace.fs.delete(vscode.Uri.file(file('pkg')), { recursive: true });
}

export function changeId(result: QueryResult, relative: string): string {
  const change = result.changes?.find((c) => c.path === relative);
  assert.ok(change, `a change to ${relative} was proposed`);
  return change.id;
}

/**
 * Replaces a `vscode.window` function for one test, so modal dialogs answer
 * themselves. `asked` has each message, and `details` the detail of each
 * dialog that has one, such as the command dialog's.
 */
export async function answering<T>(
  answer: string | undefined,
  work: () => Promise<T>
): Promise<{ result: T; asked: string[]; details: string[] }> {
  const window = vscode.window as unknown as Record<string, unknown>;
  const original = window.showWarningMessage;
  const asked: string[] = [];
  const details: string[] = [];
  window.showWarningMessage = async (message: string, options?: unknown) => {
    asked.push(message);
    const detail = (options as vscode.MessageOptions | undefined)?.detail;
    if (typeof detail === 'string') details.push(detail);
    return answer;
  };
  try {
    return { result: await work(), asked, details };
  } finally {
    window.showWarningMessage = original;
  }
}

/**
 * Runs `work` with the mock model playing `replies`, then puts back the
 * script the other tests share. The agent reads its script at each request.
 */
export async function withMockScript<T>(replies: unknown[], work: () => Promise<T>): Promise<T> {
  const scriptPath = process.env.LCA_MOCK_SCRIPT;
  assert.ok(scriptPath, 'runTests.ts gives the mock model a script');
  const original = fs.readFileSync(scriptPath, 'utf8');
  fs.writeFileSync(scriptPath, JSON.stringify(replies));
  try {
    return await work();
  } finally {
    fs.writeFileSync(scriptPath, original);
  }
}

/** Runs `work` with a user setting of the extension changed, then puts it back. */
export async function withSetting<T>(key: string, value: unknown, work: () => Promise<T>): Promise<T> {
  const config = vscode.workspace.getConfiguration('localCodeAssistant');
  await config.update(key, value, vscode.ConfigurationTarget.Global);
  try {
    return await work();
  } finally {
    await config.update(key, undefined, vscode.ConfigurationTarget.Global);
  }
}
