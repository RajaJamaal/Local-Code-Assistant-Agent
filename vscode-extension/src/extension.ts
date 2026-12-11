import * as vscode from 'vscode';
import { describeFailure, parseAgentOutput } from './lib/agentOutput';
import { buildAgentArgs } from './lib/cliArgs';
import { formatContext, notesIn, referencesIn, ResolvedReference, Selection } from './lib/context';
import { expandEnv } from './lib/env';
import { createNonce, renderWebviewHtml } from './lib/html';
import { parseWebviewMessage } from './lib/messages';
import { resolveInsideRoot } from './lib/paths';
import { FormMessage, FormState, QueryResult } from './lib/types';
import * as cp from 'child_process';

interface QueryOverrides {
  strategy?: string;
  model?: string;
  contexts?: string[];
  temperature?: number;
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
  strategy: 'constrained',
  model: 'phi4-mini:3.8b',
  temperature: 0.1,
  showHistory: false,
  tipsVisible: true
};
const MAX_HISTORY = 20;
const STORAGE_KEY = 'localCodeAssistant.state';
let extContext: vscode.ExtensionContext;
let statusMessage = 'Ready';

/**
 * How long a request may run before the extension stops it. A task of three
 * model steps takes about a minute on a laptop CPU. Phase 4 replaces this
 * limit with streaming and a Stop button.
 */
const REQUEST_TIMEOUT_MS = 300_000;

function getConfig() {
  const config = vscode.workspace.getConfiguration('localCodeAssistant');
  const pythonDefault = process.platform === 'win32' ? 'python' : 'python3';
  return {
    pythonPath: expandEnv(config.get<string>('pythonPath', pythonDefault) ?? '', pythonDefault),
    strategy: config.get<string>('toolCalling', 'constrained'),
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The selection in the active editor, if any, with its workspace-relative path. */
function currentSelection(): Selection | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selection.isEmpty || editor.document.isUntitled) return undefined;
  return {
    path: vscode.workspace.asRelativePath(editor.document.uri, false),
    startLine: editor.selection.start.line + 1,
    endLine: editor.selection.end.line + 1,
    text: editor.document.getText(editor.selection)
  };
}

/** Reads each `@` reference inside the workspace root; see lib/context.ts. */
async function resolveReferences(refs: string[], root: string): Promise<ResolvedReference[]> {
  const resolved: ResolvedReference[] = [];
  for (const ref of refs) {
    const real = resolveInsideRoot(root, ref);
    if (!real) {
      resolved.push({ ref, kind: 'missing' });
      continue;
    }
    const target = vscode.Uri.file(real);
    try {
      const stat = await vscode.workspace.fs.stat(target);
      if (stat.type === vscode.FileType.File) {
        const data = await vscode.workspace.fs.readFile(target);
        resolved.push({ ref, kind: 'file', text: Buffer.from(data).toString('utf8') });
      } else if (stat.type === vscode.FileType.Directory) {
        const files = await vscode.workspace.findFiles(
          new vscode.RelativePattern(target, '**/*'),
          '**/{.git,.hg,.svn,.vscode,.idea,.venv,node_modules}/**',
          20
        );
        resolved.push({ ref, kind: 'folder', entries: files.map((u) => vscode.workspace.asRelativePath(u, false)) });
      }
    } catch {
      resolved.push({ ref, kind: 'missing' });
    }
  }
  return resolved;
}

async function buildContext(contexts: string[], prompt: string, root: string, includeSelection: boolean): Promise<string> {
  return formatContext({
    notes: notesIn(contexts),
    references: await resolveReferences(referencesIn(contexts, prompt), root),
    selection: includeSelection ? currentSelection() : undefined
  });
}

async function runQuery(
  query: string,
  output: vscode.OutputChannel,
  overrides?: QueryOverrides,
  includeSelection = true
): Promise<QueryResult | null> {
  const config = getConfig();
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];

  if (!workspaceFolder) {
    vscode.window.showErrorMessage('Open a folder before running the assistant: it works on the files in that folder.');
    return null;
  }

  const cwd = config.workingDirectory ? config.workingDirectory : workspaceFolder.uri.fsPath;
  const strategy = overrides?.strategy ?? formState.strategy ?? config.strategy;
  const model = overrides?.model ?? formState.model ?? config.model;
  const temperature = overrides?.temperature ?? formState.temperature;
  const baseContexts = overrides?.contexts ?? formState.contexts ?? [];

  const context = await buildContext(baseContexts, query, workspaceFolder.uri.fsPath, includeSelection);
  const args = buildAgentArgs({ model, strategy, temperature, query });
  output.appendLine(`Running the agent with ${model} (${strategy} tool calling)...`);
  output.appendLine(`Python: ${config.pythonPath}`);
  output.appendLine(`Workspace: ${cwd}`);
  output.appendLine(`Args: ${JSON.stringify(args)}`);
  output.appendLine(`Context: ${Buffer.byteLength(context, 'utf8')} bytes`);

  return new Promise<QueryResult>((resolve, reject) => {
    const start = Date.now();
    const child = cp.spawn(config.pythonPath, args, { cwd });
    child.stdin.on('error', (err) => output.appendLine(`[stdin-error] ${String(err)}`));
    child.stdin.end(context);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      output.appendLine(`[timeout] No result after ${REQUEST_TIMEOUT_MS / 1000} s; stopping the agent.`);
      child.kill('SIGKILL');
    }, REQUEST_TIMEOUT_MS);

    child.on('error', (err) => {
      clearTimeout(timer);
      output.appendLine(`[spawn-error] ${String(err)}`);
      reject(new Error(`Could not start ${config.pythonPath}: ${err.message}. Check localCodeAssistant.pythonPath.`));
    });

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      const chunk = data.toString();
      stderr += chunk;
      output.append(chunk);
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      output.appendLine(`[exit] code=${code} signal=${signal} elapsed=${Date.now() - start}ms`);
      const result = timedOut ? undefined : parseAgentOutput(stdout);
      if (!result) {
        if (stdout.trim()) output.appendLine(`Raw output:\n${stdout}`);
        return reject(
          new Error(
            describeFailure({
              code,
              signal,
              stderr,
              pythonPath: config.pythonPath,
              timedOutAfterMs: timedOut ? REQUEST_TIMEOUT_MS : undefined
            })
          )
        );
      }
      if (!result.success) {
        output.appendLine(`[failed] ${result.error}`);
        return reject(new Error(result.error ?? 'The agent failed without saying why.'));
      }
      const response = result.response ?? '';
      output.appendLine(response);
      resolve({
        response,
        cwd,
        filePath: result.filesWritten[0],
        timestamp: Date.now(),
        prompt: query,
        contexts: baseContexts.length ? baseContexts : undefined,
        strategy,
        model,
        temperature,
        steps: result.steps,
        elapsedSeconds: result.elapsedSeconds,
        usage: result.usage
      });
    });
  });
}

export function activate(context: vscode.ExtensionContext) {
  extContext = context;
  loadState();
  const outputChannel = vscode.window.createOutputChannel('Local Code Assistant');
  outputChannel.appendLine('[local-code-assistant] Extension activated');

  const baseConfig = getConfig();
  formState.strategy = formState.strategy || baseConfig.strategy;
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
      strategy: data.strategy ?? baseConfig.strategy,
      model: data.model ?? baseConfig.model,
      temperature: typeof data.temperature === 'number' ? data.temperature : formState.temperature ?? 0.1,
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
            strategy: data.strategy,
            model: data.model,
            temperature: data.temperature,
            contexts: data.contexts
          })
      );

      if (!result) return;

      chatViewProvider?.addResponse(result);
      outputChannel.show(true);
      statusMessage = 'Ready';
      chatViewProvider?.setStatus(statusMessage);
    } catch (error) {
      statusMessage = `Error: ${errorMessage(error)}`;
      chatViewProvider?.setStatus(statusMessage);
      vscode.window.showErrorMessage(errorMessage(error));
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
      vscode.window.showErrorMessage(errorMessage(error));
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
        async () => runQuery(query, outputChannel, undefined, false)
      );
      if (!result) return;
      chatViewProvider?.addResponse(result);
      outputChannel.show(true);
    } catch (error) {
      vscode.window.showErrorMessage(errorMessage(error));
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
      defaultStrategy: config.strategy,
      defaultModel: config.model
    });
  }

  addResponse(result: QueryResult) {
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
