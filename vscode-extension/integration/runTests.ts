/**
 * Runs the integration tests inside a real VS Code (`npm run test:integration`).
 *
 * `@vscode/test-electron` downloads VS Code into `.vscode-test/` once, then
 * starts it with this extension and a fresh temporary workspace. The agent
 * is the real `python -m lca serve --stdio`, with `LCA_MOCK_MODEL=1` and a
 * script of replies, so no Ollama is needed. On Linux without a display,
 * run it under `xvfb-run -a`.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTests } from '@vscode/test-electron';

/** The mock model's replies for every chat: read a file, change it, create one, answer. */
const SCRIPT = [
  { action: 'read_file', file_path: 'a.py' },
  { action: 'write_file', file_path: 'a.py', content: 'x = 2\n' },
  { action: 'write_file', file_path: 'pkg/new.py', content: 'y = 3\n' },
  { action: 'final_answer', answer: 'Changed a.py and created pkg/new.py.' },
];

async function main(): Promise<void> {
  const extensionDevelopmentPath = path.resolve(__dirname, '..', '..');
  const repository = path.resolve(extensionDevelopmentPath, '..');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-integration-'));
  const workspace = path.join(scratch, 'workspace');
  fs.mkdirSync(workspace);
  const script = path.join(scratch, 'script.json');
  fs.writeFileSync(script, JSON.stringify(SCRIPT));
  const python =
    process.env.LOCAL_CODE_ASSISTANT_PYTHON ??
    path.join(repository, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

  try {
    await runTests({
      version: process.env.VSCODE_VERSION ?? 'stable',
      extensionDevelopmentPath,
      extensionTestsPath: path.resolve(__dirname, 'suite', 'index'),
      launchArgs: [
        workspace,
        '--disable-extensions',
        '--disable-workspace-trust',
        '--skip-welcome',
        '--skip-release-notes',
        `--user-data-dir=${path.join(scratch, 'user-data')}`,
      ],
      extensionTestsEnv: {
        LCA_MOCK_MODEL: '1',
        LCA_MOCK_SCRIPT: script,
        LOCAL_CODE_ASSISTANT_PYTHON: python,
      },
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
