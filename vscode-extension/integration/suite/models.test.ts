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

  const first = await pickModel('qwen2.5-coder:3b');
  assert.deepEqual(
    first.map((item) => item.name),
    ['phi4-mini:3.8b', 'qwen2.5-coder:3b'],
    'the models come from Ollama, the one in use first'
  );
  assert.equal(first[0].label, '$(check) phi4-mini:3.8b');
  assert.equal(first[0].description, '3.8B · Q4_K_M · 2.5 GB');
  assert.equal(first[0].detail, 'in use, loaded in memory');

  const second = await pickModel('phi4-mini:3.8b');
  assert.equal(second[0].label, '$(check) qwen2.5-coder:3b', 'the choice is now in use');
});
