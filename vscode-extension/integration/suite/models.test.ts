// Phase 5 in a real VS Code: the model picker lists the models Ollama has
// installed (here a stub Ollama API) and remembers the choice.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { test } from './harness';

const EXTENSION_ID = 'local-dev.local-code-assistant';

interface Pick extends vscode.QuickPickItem {
  name: string;
}

/** Runs the picker with showQuickPick stubbed; returns what it offered. */
async function pickModel(choose: string | undefined): Promise<Pick[]> {
  const window = vscode.window as { showQuickPick: unknown };
  const original = window.showQuickPick;
  let offered: Pick[] = [];
  window.showQuickPick = async (items: Pick[] | Thenable<Pick[]>) => {
    offered = await items;
    return offered.find((item) => item.name === choose);
  };
  try {
    await vscode.commands.executeCommand('localCodeAssistant.selectModel');
  } finally {
    window.showQuickPick = original;
  }
  return offered;
}

test('the model picker lists installed models and remembers the choice', async () => {
  await vscode.extensions.getExtension(EXTENSION_ID)?.activate();

  const first = await pickModel('phi4-mini:3.8b');
  assert.deepEqual(
    first.map((item) => item.name),
    ['qwen3:4b', 'phi4-mini:3.8b'],
    'the models come from Ollama, the one in use first'
  );
  assert.equal(first[0].label, '$(check) qwen3:4b');
  assert.equal(first[0].description, '4.0B · Q4_K_M · 2.5 GB');
  assert.equal(first[0].detail, 'in use, loaded in memory');

  const second = await pickModel('qwen3:4b');
  assert.equal(second[0].label, '$(check) phi4-mini:3.8b', 'the choice is now in use');
});
