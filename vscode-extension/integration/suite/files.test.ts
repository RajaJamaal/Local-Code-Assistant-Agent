// BUG-7 in a real VS Code: @ suggestions search the whole workspace and
// follow files as they are created and deleted.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { WorkspaceFiles } from '../../src/workspaceFiles';
import { test } from './harness';

function uri(relative: string): vscode.Uri {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, 'the test workspace is open');
  return vscode.Uri.joinPath(folder.uri, relative);
}

async function eventually(condition: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`timed out waiting until ${what}`);
}

async function paths(files: WorkspaceFiles, query: string): Promise<string[]> {
  return (await files.search(query)).map((match) => match.path);
}

test('@ search finds files anywhere and follows creates and deletes', async () => {
  await vscode.workspace.fs.writeFile(uri('src/existing_module.py'), Buffer.from(''));
  const files = new WorkspaceFiles();
  try {
    assert.ok((await paths(files, 'existmod')).includes('src/existing_module.py'), 'files present at the start are found');

    const deep = 'deep/inside/the/tree/target_widget.py';
    await vscode.workspace.fs.writeFile(uri(deep), Buffer.from('w = 1\n'));
    await vscode.workspace.fs.writeFile(uri('node_modules/lib/target_widget.js'), Buffer.from(''));
    await eventually(async () => (await paths(files, 'targwid'))[0] === deep, 'a new file is suggested first');
    assert.ok((await paths(files, 'deepinside')).includes('deep/inside/'), 'its folders are suggested too');
    assert.ok(
      (await paths(files, 'targwid')).every((p) => !p.startsWith('node_modules')),
      'dependency folders are never suggested'
    );

    await vscode.workspace.fs.delete(uri('deep'), { recursive: true });
    await eventually(async () => !(await paths(files, 'targwid')).includes(deep), 'a deleted folder is forgotten');
  } finally {
    files.dispose();
    for (const folder of ['src', 'node_modules']) {
      await vscode.workspace.fs.delete(uri(folder), { recursive: true }).then(undefined, () => undefined);
    }
    await vscode.workspace.fs.delete(uri('deep'), { recursive: true }).then(undefined, () => undefined);
  }
});
