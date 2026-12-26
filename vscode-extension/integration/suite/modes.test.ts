// ADR-0024 in a real VS Code: in Ask mode the agent only reads, so the same
// scripted reply that proposes two changes in Edit mode proposes none.
import * as assert from 'assert';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { QueryResult } from '../../src/lib/types';
import { test } from './harness';
import { file } from './helpers';

interface ModePick extends vscode.QuickPickItem {
  mode: string;
}

/** Runs the mode picker with showQuickPick stubbed; returns what it offered and the mode in use after. */
async function pickMode(label: string): Promise<{ offered: ModePick[]; mode: string | undefined }> {
  const window = vscode.window as { showQuickPick: unknown };
  const original = window.showQuickPick;
  let offered: ModePick[] = [];
  window.showQuickPick = async (items: ModePick[] | Thenable<ModePick[]>) => {
    offered = await items;
    return offered.find((item) => item.label === label);
  };
  try {
    const mode = await vscode.commands.executeCommand<string>('localCodeAssistant.setMode');
    return { offered, mode };
  } finally {
    window.showQuickPick = original;
  }
}

test('the mode picker offers Ask and Edit and sets the one chosen', async () => {
  const { offered, mode } = await pickMode('Ask');
  try {
    assert.deepStrictEqual(
      offered.map((pick) => pick.label),
      ['Ask', 'Edit']
    );
    assert.strictEqual(mode, 'ask');
  } finally {
    assert.strictEqual(await vscode.commands.executeCommand('localCodeAssistant.setMode', 'edit'), 'edit');
  }
});

test('Ask mode answers without proposing a change', async () => {
  await vscode.workspace.fs.writeFile(vscode.Uri.file(file('a.py')), Buffer.from('x = 1\n'));
  if (fs.existsSync(file('pkg'))) await vscode.workspace.fs.delete(vscode.Uri.file(file('pkg')), { recursive: true });
  await vscode.commands.executeCommand('localCodeAssistant.setMode', 'ask');
  try {
    // The mock's script writes a.py and pkg/new.py: the server refuses both in Ask mode.
    const result = await vscode.commands.executeCommand<QueryResult | undefined>(
      'localCodeAssistant.runQuery',
      'Change a.py and add pkg/new.py'
    );
    assert.ok(result, 'the request was answered');
    assert.strictEqual(result.mode, 'ask');
    assert.strictEqual(result.changes, undefined, 'nothing is proposed');
    assert.strictEqual(fs.readFileSync(file('a.py'), 'utf8'), 'x = 1\n');
    assert.strictEqual(fs.existsSync(file('pkg')), false);
  } finally {
    await vscode.commands.executeCommand('localCodeAssistant.setMode', 'edit');
  }
});
