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
 * Once VS Code holds a document for a.py, the reset goes through that document
 * and saves it, as Apply does. A write to the disk behind its back reaches the
 * document only when the file watcher reports it. Until then the document can
 * show the right text while VS Code's record of the file on disk is out of
 * date, and VS Code refuses the next save from it as "File Modified Since":
 * it compares the file's time and size on disk with that record, not with the
 * text.
 */
export async function resetWorkspace(): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  const a = vscode.Uri.file(file('a.py'));
  if (!fs.existsSync(a.fsPath)) await vscode.workspace.fs.writeFile(a, Buffer.from(A_PY));
  const document = await vscode.workspace.openTextDocument(a);
  const edited = document.getText() !== A_PY;
  if (edited) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), A_PY);
    assert.ok(await vscode.workspace.applyEdit(edit), 'a.py is reset in VS Code');
  }
  if (edited || document.isDirty) assert.ok(await document.save(), 'VS Code saves a.py');
  assert.strictEqual(fs.readFileSync(a.fsPath, 'utf8'), A_PY, 'a.py is reset on disk');
  if (fs.existsSync(file('pkg'))) await vscode.workspace.fs.delete(vscode.Uri.file(file('pkg')), { recursive: true });
}

export function changeId(result: QueryResult, relative: string): string {
  const change = result.changes?.find((c) => c.path === relative);
  assert.ok(change, `a change to ${relative} was proposed`);
  return change.id;
}

/** Replaces a `vscode.window` function for one test, so modal dialogs answer themselves. */
export async function answering<T>(
  answer: string | undefined,
  work: () => Promise<T>
): Promise<{ result: T; asked: string[] }> {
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
