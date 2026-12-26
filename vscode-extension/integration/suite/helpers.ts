/** Helpers shared by the review tests and the tests of a reopened window. */

import * as assert from 'assert';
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
