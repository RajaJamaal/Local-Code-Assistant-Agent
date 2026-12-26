/**
 * Runs the integration tests inside a real VS Code (`npm run test:integration`).
 *
 * `@vscode/test-electron` downloads VS Code into `.vscode-test/` once, then
 * starts it with this extension and a fresh temporary workspace. The agent
 * is the real `python -m lca serve --stdio`, with `LCA_MOCK_MODEL=1` and a
 * script of replies, so no Ollama is needed: the status bar and the model
 * picker talk to a stub Ollama API on a free local port. On Linux without a
 * display, run it under `xvfb-run -a`.
 *
 * VS Code is started twice. The first session runs `suite/` and closes the
 * window with a proposal waiting; the second opens the same workspace and
 * profile again and runs `reopened/`, which applies it (ADR-0023).
 */

import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { runTests } from '@vscode/test-electron';

/**
 * The mock model's replies for every chat: read a file, change it, create one, answer.
 * The new file imports a name `a.py` does not define, so the changes leave a problem.
 */
const SCRIPT = [
  { action: 'read_file', file_path: 'a.py' },
  { action: 'write_file', file_path: 'a.py', content: 'x = 2\n' },
  { action: 'write_file', file_path: 'pkg/new.py', content: 'from a import y\n' },
  { action: 'final_answer', answer: 'Changed a.py and created pkg/new.py.' },
];

/** What the stub Ollama answers, by path. */
const OLLAMA_REPLIES: Record<string, unknown> = {
  '/api/version': { version: '0.0.0-stub' },
  '/api/tags': {
    models: [
      { name: 'qwen3:4b', size: 2_497_293_931, details: { parameter_size: '4.0B', quantization_level: 'Q4_K_M' } },
      { name: 'phi4-mini:3.8b', size: 2_491_876_774, details: { parameter_size: '3.8B', quantization_level: 'Q4_K_M' } },
    ],
  },
  '/api/ps': { models: [{ name: 'qwen3:4b' }] },
};

function startStubOllama(): Promise<http.Server> {
  const server = http.createServer((request, response) => {
    const reply = OLLAMA_REPLIES[request.url ?? ''];
    response.writeHead(reply ? 200 : 404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(reply ?? { error: 'not found' }));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function main(): Promise<void> {
  const extensionDevelopmentPath = path.resolve(__dirname, '..', '..');
  const repository = path.resolve(extensionDevelopmentPath, '..');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-integration-'));
  const workspace = path.join(scratch, 'workspace');
  fs.mkdirSync(workspace);
  const script = path.join(scratch, 'script.json');
  fs.writeFileSync(script, JSON.stringify(SCRIPT));
  const handoff = path.join(scratch, 'handoff.json');
  const python =
    process.env.LOCAL_CODE_ASSISTANT_PYTHON ??
    path.join(repository, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

  const ollama = await startStubOllama();
  const { port } = ollama.address() as AddressInfo;

  const session = (tests: string) =>
    runTests({
      version: process.env.VSCODE_VERSION ?? 'stable',
      extensionDevelopmentPath,
      extensionTestsPath: path.resolve(__dirname, tests, 'index'),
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
        OLLAMA_HOST: `127.0.0.1:${port}`,
        LCA_INTEGRATION_HANDOFF: handoff,
      },
    });

  try {
    await session('suite');
    await session('reopened');
  } finally {
    ollama.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
