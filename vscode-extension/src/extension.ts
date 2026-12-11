
import * as vscode from 'vscode';
import { buildCliArgs } from './lib/cliArgs';
import { expandEnv } from './lib/env';
import { createNonce, renderWebviewHtml } from './lib/html';
import { parseWebviewMessage } from './lib/messages';
import { resolveInsideRoot } from './lib/paths';
import { FormMessage, FormState, QueryResult } from './lib/types';
import * as cp from 'child_process';
import * as path from 'path';
import * as fs from 'fs';

interface QueryOverrides {
  backend?: string;
  model?: string;
  contexts?: string[];
  temperature?: number;
  mode?: string;
  includeHistory?: boolean;
}

interface PersistedState {
  form: FormState;
  history: QueryResult[];
}

const responseHistory: QueryResult[] = [];
let chatViewProvider: ChatViewProvider | undefined;
let formState: FormState = {
  prompt: '',
  contexts: [],
  backend: 'langgraph',
  model: 'phi4-mini:3.8b',
  temperature: 0.1,
  mode: 'assistant',
  showHistory: false,
  tipsVisible: true
};
const MAX_HISTORY = 20;
const STORAGE_KEY = 'localCodeAssistant.state';
let extContext: vscode.ExtensionContext;
let statusMessage = 'Ready';

const DEFAULT_CLI_PATH = 'scripts/cli/langgraph_agent.py';

function getConfig() {
  const config = vscode.workspace.getConfiguration('localCodeAssistant');
  const pythonDefault = process.platform === 'win32' ? 'python' : 'python3';
  return {
    pythonPath: expandEnv(config.get<string>('pythonPath', pythonDefault) ?? '', pythonDefault),
    cliPath: expandEnv(config.get<string>('cliPath', '') ?? '', DEFAULT_CLI_PATH),
    backend: config.get<string>('backend', 'langgraph'),
    model: config.get<string>('model', 'phi4-mini:3.8b'),
    workingDirectory: config.get<string>('workingDirectory', '')
  };
}

function persistState() {
  if (!extContext) return;
  const payload: PersistedState = { form: formState, history: responseHistory };
  extContext.globalState.update(STORAGE_KEY, payload);
}

function loadState() {
  if (!extContext) return;
  const data = extContext.globalState.get<PersistedState>(STORAGE_KEY);
  if (data) {
    formState = { ...formState, ...data.form, prompt: '', contexts: [] };
    responseHistory.splice(0, responseHistory.length, ...data.history.slice(-MAX_HISTORY));
  }
}

function extractFilePath(response: string): string | undefined {
  const match = response.match(/Successfully wrote to '([^']+)'/);
  return match ? match[1] : undefined;
}

async function buildAugmentedContext(
  baseContexts: string[] | null,
  prompt: string,
  workspaceUri: vscode.Uri
): Promise<string> {
  const pieces: string[] = [];
  if (baseContexts && baseContexts.length) {
    const cleaned = baseContexts.filter((c) => c && c.trim()).map((c) => c.trim());
    if (cleaned.length) {
      pieces.push(`User context:\n${cleaned.join('\n')}`);
    }
  }

  // Include open editors (small cap)
  const openEditors = vscode.window.visibleTextEditors;
  for (const editor of openEditors) {
    const doc = editor.document;
    if (doc.isUntitled) continue;
    const rel = vscode.workspace.asRelativePath(doc.uri, false);
    const text = doc.getText().slice(0, 8000);
    pieces.push(`Open file: ${rel}\n${text}`);
  }

  // Resolve @ references in baseContext + prompt
  const combined = `${(baseContexts || []).join(' ')}\n${prompt}`;
  const tokens = Array.from(new Set((combined.match(/@[^\s]+/g) || []).map((t) => t.slice(1))));
  for (const token of tokens) {
    const real = resolveInsideRoot(workspaceUri.fsPath, token);
    if (!real) {
      pieces.push(`@${token}: not found in the workspace, or not allowed.`);
      continue;
    }
    const target = vscode.Uri.file(real);
    try {
      const stat = await vscode.workspace.fs.stat(target);
      if (stat.type === vscode.FileType.File) {
        const data = await vscode.workspace.fs.readFile(target);
        const text = Buffer.from(data).toString('utf8').slice(0, 8000);
        pieces.push(`@${token}:\n${text}`);
      } else if (stat.type === vscode.FileType.Directory) {
        const files = await vscode.workspace.findFiles(
          new vscode.RelativePattern(target, '**/*'),
          '**/{.git,.hg,.svn,.vscode,.idea,.venv,node_modules}/**',
          5
        );
        const rels = files.map((u) => vscode.workspace.asRelativePath(u, false));
        pieces.push(`@${token} (folder listing):\n${rels.join('\n')}`);
      }
    } catch {
      // ignore missing
    }
  }

  return pieces.join('\n\n');
}

async function runQuery(
  query: string,
  output: vscode.OutputChannel,
  overrides?: QueryOverrides
): Promise<QueryResult | null> {
  const config = getConfig();
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];

  if (!workspaceFolder) {
    vscode.window.showErrorMessage('Open a folder containing the Local Code Assistant project before running the command.');
    return null;
  }

  const cwd = config.workingDirectory ? config.workingDirectory : workspaceFolder.uri.fsPath;
  const resolvedCliPath = path.isAbsolute(config.cliPath) ? config.cliPath : path.join(cwd, config.cliPath);

  if (!fs.existsSync(resolvedCliPath)) {
    vscode.window.showErrorMessage(`LangGraph CLI not found at ${resolvedCliPath}`);
    return null;
  }

  const mode = overrides?.mode ?? formState.mode ?? 'assistant';
  const backend = mode === 'agent' ? 'langgraph' : overrides?.backend ?? formState.backend ?? config.backend;
  const model = overrides?.model ?? formState.model ?? config.model;
  const temperature = overrides?.temperature ?? formState.temperature;
  const baseContexts = overrides?.contexts ?? formState.contexts;

  const augmentedContext = await buildAugmentedContext(baseContexts, query, workspaceFolder.uri);

  const args = buildCliArgs({ cliPath: resolvedCliPath, backend, model, temperature, query });
  output.appendLine(`Running local agent (${backend}) with model '${model}'...`);
  output.appendLine(`Python: ${config.pythonPath}`);
  output.appendLine(`Resolved CLI: ${resolvedCliPath}`);
  output.appendLine(`CWD: ${cwd}`);
  output.appendLine(`Args: ${JSON.stringify(args)}`);
  output.appendLine(`Context bytes: ${Buffer.byteLength(augmentedContext || '', 'utf8')}, prompt len: ${query.length}`);

  return new Promise<QueryResult>((resolve, reject) => {
    const start = Date.now();
    const timeoutMs = 60000;
    const child = cp.spawn(config.pythonPath, args, { cwd });
    child.stdin.on('error', (err) => output.appendLine(`[stdin-error] ${String(err)}`));
    child.stdin.end(augmentedContext);
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      output.appendLine(`[timeout] No response after ${timeoutMs / 1000}s, killing process.`);
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      output.appendLine(`[spawn-error] ${String(err)}`);
      reject(err);
    });

    child.stdout.on('data', (data) => {
      stdout += data.toString();
      output.appendLine(`[stdout] ${data.toString().slice(0, 4000)}`);
    });

    child.stderr.on('data', (data) => {
      const chunk = data.toString();
      stderr += chunk;
      output.append(chunk);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      output.appendLine(`[exit] code=${code} elapsed=${Date.now() - start}ms`);
      if (code !== 0) {
        const error = new Error(`Local agent exited with code ${code}`);
        if (stderr) {
          output.appendLine(stderr);
        }
        return reject(error);
      }

      const jsonLine = stdout.trim().split('\n').filter(Boolean).pop() ?? '';
      try {
        const payload = JSON.parse(jsonLine);
        const response = payload.response ?? payload.error ?? stdout.trim();
        const usage = payload.usage;
        output.appendLine(response);
        vscode.window.showInformationMessage('Local agent response received.');
       resolve({
         response,
         cwd,
         timestamp: Date.now(),
         prompt: query,
          contexts: baseContexts && baseContexts.length ? baseContexts : undefined,
          backend,
          model,
          temperature,
          mode,
          usage
        });
      } catch {
        output.appendLine('Raw output:');
        output.appendLine(stdout);
        reject(new Error('Failed to parse agent output. Check the output channel for details.'));
      }
    });
  });
}

export function activate(context: vscode.ExtensionContext) {
  extContext = context;
  loadState();
  const outputChannel = vscode.window.createOutputChannel('Local Code Assistant');
  outputChannel.appendLine('[local-code-assistant] Extension activated');

  const baseConfig = getConfig();
  formState.backend = formState.backend || baseConfig.backend;
  formState.model = formState.model || baseConfig.model;

  const handleSubmit = async (data: FormMessage) => {
    const prompt = data.prompt?.trim();
    if (!prompt) {
      vscode.window.showWarningMessage('Please enter a prompt.');
      return;
    }

    formState = {
      prompt,
      contexts: data.contexts ?? formState.contexts ?? [],
      backend: data.backend ?? baseConfig.backend,
      model: data.model ?? baseConfig.model,
      temperature: typeof data.temperature === 'number' ? data.temperature : formState.temperature ?? 0.1,
      mode: data.mode ?? formState.mode,
      showHistory: data.showHistory ?? formState.showHistory,
      tipsVisible: data.tipsVisible ?? formState.tipsVisible
    };
    persistState();

    try {
      statusMessage = 'Running...';
      chatViewProvider?.setStatus(statusMessage);
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Local Code Assistant',
          cancellable: false
        },
        async () =>
          runQuery(prompt, outputChannel, {
            backend: data.backend,
            model: data.model,
            temperature: data.temperature,
            contexts: data.contexts,
            mode: data.mode
          })
      );

      if (!result) return;

      chatViewProvider?.addResponse(result);
      outputChannel.show(true);
      statusMessage = 'Ready';
      chatViewProvider?.setStatus(statusMessage);
    } catch (error) {
      statusMessage = `Error: ${String(error)}`;
      chatViewProvider?.setStatus(statusMessage);
      vscode.window.showErrorMessage(String(error));
    }
  };

  chatViewProvider = new ChatViewProvider(context.extensionUri, handleSubmit);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('localCodeAssistant.history', chatViewProvider)
  );

  const runQueryCommand = vscode.commands.registerCommand('localCodeAssistant.runQuery', async () => {
    const query = await vscode.window.showInputBox({
      prompt: 'Ask the local coding assistant',
      placeHolder: "e.g. Create a file called hello.py that prints 'Hello'",
      ignoreFocusOut: true
    });

    if (!query) return;

    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Local Code Assistant',
          cancellable: false
        },
        async () => runQuery(query, outputChannel)
      );
      if (!result) return;
      chatViewProvider?.addResponse(result);
      outputChannel.show(true);
    } catch (error) {
      vscode.window.showErrorMessage(String(error));
    }
  });

  const runSelectionCommand = vscode.commands.registerCommand('localCodeAssistant.runSelection', async () => {
    const editor = vscode.window.activeTextEditor;
    const selectedText = editor?.document.getText(editor.selection).trim() ?? '';

    if (!selectedText) {
      vscode.window.showWarningMessage('Select some code/text before running this command.');
      return;
    }

    const instruction = await vscode.window.showInputBox({
      prompt: 'Describe what you want done with the selected text (optional)',
      placeHolder: 'e.g. Review this function',
      ignoreFocusOut: true
    });

    const query = instruction ? `${instruction}\n\nContext:\n${selectedText}` : selectedText;

    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Local Code Assistant (Selection)',
          cancellable: false
        },
        async () => runQuery(query, outputChannel)
      );
      if (!result) return;
      chatViewProvider?.addResponse(result);
      outputChannel.show(true);
    } catch (error) {
      vscode.window.showErrorMessage(String(error));
    }
  });

  const openPanelCommand = vscode.commands.registerCommand('localCodeAssistant.openPanel', async () => {
    if (!chatViewProvider) {
      vscode.window.showInformationMessage('Sidebar not ready yet.');
      return;
    }
    chatViewProvider.reveal();
  });

  context.subscriptions.push(runQueryCommand, runSelectionCommand, openPanelCommand, outputChannel);
}

export function deactivate() {}

class ChatViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private currentStatus = statusMessage;
  constructor(private readonly extensionUri: vscode.Uri, private readonly submitHandler: (data: FormMessage) => void) {}

  resolveWebviewView(webviewView: vscode.WebviewView) {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')]
    };
    webviewView.webview.html = this.getHtml(webviewView.webview);
    this.postState();

    webviewView.webview.onDidReceiveMessage(async (raw: unknown) => {
      const message = parseWebviewMessage(raw);
      if (!message) {
        console.warn('[local-code-assistant] Ignored a malformed message from the webview.');
        return;
      }
      switch (message.command) {
        case 'runQuery':
          this.submitHandler(message.data);
          return;
        case 'newChat':
          formState.prompt = '';
          formState.contexts = [];
          persistState();
          this.postState();
          return;
        case 'copy': {
          const entry = responseHistory[message.index];
          if (!entry) return;
          await vscode.env.clipboard.writeText(entry.response);
          vscode.window.showInformationMessage('Response copied to clipboard.');
          return;
        }
        case 'openFile': {
          const entry = responseHistory[message.index];
          if (!entry?.filePath) {
            vscode.window.showErrorMessage('No file path found for this response.');
            return;
          }
          const resolvedPath = resolveInsideRoot(entry.cwd, entry.filePath);
          if (!resolvedPath) {
            vscode.window.showErrorMessage(`File not found in the workspace: ${entry.filePath}`);
            return;
          }
          try {
            const doc = await vscode.workspace.openTextDocument(resolvedPath);
            await vscode.window.showTextDocument(doc);
          } catch (error) {
            vscode.window.showErrorMessage(`Failed to open file: ${error}`);
          }
          return;
        }
      }
    });
  }

  private async postState() {
    if (!this.view) return;
    const files = await this.getWorkspaceFiles();
    this.view.webview.postMessage({
      command: 'hydrate',
      formState,
      suggestions: files,
      status: this.currentStatus
    });
  }
  setStatus(status: string) {
    this.currentStatus = status;
    this.postState();
  }

  private async getWorkspaceFiles(): Promise<string[]> {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders) return [];
    try {
      const uris = await vscode.workspace.findFiles(
        '**/*',
        '**/{.git,node_modules,.venv}/**',
        60
      );
      const rel = uris.map((u) => vscode.workspace.asRelativePath(u, false));
      const prefixed = rel.map((p) => `@${p}`);
      // Limit total suggestions to keep the dropdown compact
      return Array.from(new Set(prefixed)).slice(0, 30);
    } catch {
      return [];
    }
  }

  private getHtml(webview: vscode.Webview): string {
    const config = getConfig();
    const media = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', file)).toString();
    return renderWebviewHtml({
      cspSource: webview.cspSource,
      nonce: createNonce(),
      scriptUri: media('webview.js'),
      styleUri: media('webview.css'),
      history: responseHistory,
      form: formState,
      defaultBackend: config.backend,
      defaultModel: config.model
    });
  }

  addResponse(result: QueryResult) {
    result.filePath = extractFilePath(result.response);
    responseHistory.push(result);
    if (responseHistory.length > MAX_HISTORY) {
      responseHistory.splice(0, responseHistory.length - MAX_HISTORY);
    }
    persistState();
    this.refresh();
  }

  refresh() {
    if (this.view) {
      this.view.webview.html = this.getHtml(this.view.webview);
      this.postState();
    }
  }

  reveal() {
    this.view?.show?.(true);
  }
}
