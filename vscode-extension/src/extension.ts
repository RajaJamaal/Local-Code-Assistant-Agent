import * as cp from 'child_process';
import * as vscode from 'vscode';
import { AgentClient, AgentError } from './lib/agentClient';
import { ChangeStore, ProposedChange, summarize } from './lib/changes';
import { formatContext, notesIn, referencesIn, ResolvedReference, Selection } from './lib/context';
import { expandEnv } from './lib/env';
import { describeEvent } from './lib/events';
import { createNonce, renderEntry, renderHistory, renderWebviewHtml } from './lib/html';
import { parseWebviewMessage } from './lib/messages';
import { modelPicks, resolveOllamaUrl } from './lib/ollama';
import { EXCLUDE_GLOB } from './lib/pathIndex';
import { resolveInsideRoot } from './lib/paths';
import { ApprovalRequestedParams, Strategy } from './lib/protocol';
import { formatCommand } from './lib/quote';
import { FormMessage, FormState, QueryResult, STRATEGIES } from './lib/types';
import { OllamaStatusBar } from './ollamaStatus';
import { ChangeReview } from './review';
import { WorkspaceFiles } from './workspaceFiles';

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
  tipsVisible: true
};
const MAX_HISTORY = 20;
const STORAGE_KEY = 'localCodeAssistant.state';
let extContext: vscode.ExtensionContext;
const statusMessage = 'Ready';

/** Changes proposed by the agent, waiting for Apply or Reject (ADR-0006). */
const changeStore = new ChangeStore();
let changeReview: ChangeReview | undefined;

/** The agent for this window (ADR-0005); created by the first request. */
let agent: AgentClient | undefined;
/** Stops the request in progress, from the notification's Cancel or the sidebar's Stop. */
let activeRequest: AbortController | undefined;
/** Ollama and the model, in the status bar. */
let ollamaStatus: OllamaStatusBar | undefined;

function getConfig() {
  const config = vscode.workspace.getConfiguration('localCodeAssistant');
  const pythonDefault = process.platform === 'win32' ? 'python' : 'python3';
  return {
    pythonPath: expandEnv(config.get<string>('pythonPath', pythonDefault) ?? '', pythonDefault),
    strategy: config.get<string>('toolCalling', 'constrained'),
    model: config.get<string>('model', 'phi4-mini:3.8b'),
    workingDirectory: config.get<string>('workingDirectory', ''),
    allowCommands: config.get<boolean>('allowCommands', false),
    /** The setting as written; empty means OLLAMA_HOST or the default, as for the agent. */
    ollamaUrlSetting: config.get<string>('ollamaUrl', '').trim()
  };
}

/** The Ollama server, or undefined if the setting is not an http or https URL. */
function ollamaUrl(): string | undefined {
  return resolveOllamaUrl(getConfig().ollamaUrlSetting, process.env.OLLAMA_HOST);
}

/** The model the next request uses: the sidebar's choice, else the setting. */
function currentModel(): string {
  return formState.model || getConfig().model;
}

/** Shows the installed models and lets the user choose the one to use. */
async function selectModel(): Promise<void> {
  if (!ollamaStatus) return;
  const status = await ollamaStatus.refresh();
  if (status.state === 'offline') {
    const choice = await vscode.window.showErrorMessage(
      `Cannot reach Ollama at ${status.url} (${status.error}). Start it, then try again.`,
      'Try Again'
    );
    if (choice === 'Try Again') await selectModel();
    return;
  }
  if (!status.models.length) {
    vscode.window.showInformationMessage('Ollama has no models installed. Install one with `ollama pull <model>`, then try again.');
    return;
  }
  const current = currentModel();
  const pick = await vscode.window.showQuickPick(modelPicks(status.models, status.loaded, current), {
    title: 'Model for the Local Code Assistant',
    placeHolder: `In use: ${current}`,
    matchOnDescription: true
  });
  if (pick) setModel(pick.name, true);
}

/** Uses `model` for the next requests; `fromPicker` also updates the sidebar's field. */
function setModel(model: string, fromPicker: boolean): void {
  formState.model = model;
  persistState();
  ollamaStatus?.render();
  if (fromPicker) chatViewProvider?.showModel(model);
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
    // Proposed content lives in memory only: after a reload it is gone.
    for (const entry of responseHistory) {
      for (const change of entry.changes ?? []) {
        if (change.status === 'pending') change.status = 'expired';
      }
    }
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
          EXCLUDE_GLOB,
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

function asStrategy(value: string | undefined): Strategy | undefined {
  return (STRATEGIES as readonly string[]).includes(value ?? '') ? (value as Strategy) : undefined;
}

/** Ask before the agent runs a command (ADR-0008). Only an explicit Run approves it. */
async function approveCommand(request: ApprovalRequestedParams): Promise<boolean> {
  const choice = await vscode.window.showWarningMessage(
    'The Local Code Assistant wants to run a command.',
    {
      modal: true,
      detail:
        `${formatCommand(request.command)}\n\nIn: ${request.cwd}\n\n` +
        'It runs with your permissions, without a shell. Choose Run only if you know what it does.'
    },
    'Run'
  );
  return choice === 'Run';
}

/** The agent client, created for the current settings and folder on first use. */
function getAgent(output: vscode.OutputChannel, cwd: string): AgentClient {
  if (!agent) {
    const config = getConfig();
    agent = new AgentClient({
      pythonPath: config.pythonPath,
      cwd,
      init: {
        workspace: cwd,
        model: config.model,
        strategy: asStrategy(config.strategy),
        allowCommands: config.allowCommands,
        reviewChanges: true,
        ollamaUrl: config.ollamaUrlSetting ? ollamaUrl() : undefined
      },
      spawn: (command, args, options) => cp.spawn(command, args, { cwd: options.cwd, stdio: 'pipe' }),
      approve: approveCommand,
      log: (line) => output.appendLine(line)
    });
  }
  return agent;
}

/** Stop the agent process; the next request starts a new one with the current settings. */
async function resetAgent(output: vscode.OutputChannel, reason: string): Promise<void> {
  const old = agent;
  agent = undefined;
  if (old?.running) output.appendLine(`[agent] Restarting: ${reason}.`);
  await old?.dispose();
}

interface QueryCallbacks {
  onStep(text: string): void;
  onText(delta: string): void;
}

/** Runs one request. Resolves to undefined when it was stopped or could not start. */
async function runQuery(
  query: string,
  output: vscode.OutputChannel,
  signal: AbortSignal,
  callbacks: QueryCallbacks,
  overrides?: QueryOverrides,
  includeSelection = true
): Promise<QueryResult | undefined> {
  const config = getConfig();
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];

  if (!workspaceFolder) {
    vscode.window.showErrorMessage('Open a folder before running the assistant: it works on the files in that folder.');
    return undefined;
  }

  const cwd = config.workingDirectory ? config.workingDirectory : workspaceFolder.uri.fsPath;
  const strategy = overrides?.strategy ?? formState.strategy ?? config.strategy;
  const model = overrides?.model ?? formState.model ?? config.model;
  const temperature = overrides?.temperature ?? formState.temperature;
  const baseContexts = overrides?.contexts ?? formState.contexts ?? [];

  const context = await buildContext(baseContexts, query, workspaceFolder.uri.fsPath, includeSelection);
  output.appendLine(`Request: ${model}, ${strategy} tool calling, ${Buffer.byteLength(context, 'utf8')} bytes of context.`);

  const result = await getAgent(output, cwd).chat(
    { prompt: query, context: context || undefined, model, strategy: asStrategy(strategy), temperature },
    {
      onText: callbacks.onText,
      onEvent: (event) => {
        const line = describeEvent(event);
        if (line) {
          output.appendLine(line);
          callbacks.onStep(line);
        }
      }
    },
    signal
  );
  output.appendLine(`[done] success=${result.success} steps=${result.steps} in ${result.elapsedSeconds} s`);
  if (result.cancelled) return undefined;
  if (!result.success) throw new AgentError(result.error ?? 'The agent failed without saying why.');
  const response = result.response ?? '';
  output.appendLine(response);
  const proposed = changeStore.add(cwd, result.changes);
  return {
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
    changes: proposed.length ? proposed.map(summarize) : undefined,
    changeSetId: proposed[0]?.setId,
    usage: {
      promptTokens: result.usage.inputTokens,
      completionTokens: result.usage.outputTokens,
      totalTokens: result.usage.totalTokens
    }
  };
}

/** Tells the user about proposed changes, with the first steps one click away. */
async function offerReview(changes: ProposedChange[]): Promise<void> {
  const files = changes.length === 1 ? changes[0].path : `${changes.length} files`;
  const choice = await vscode.window.showInformationMessage(
    `The assistant proposes changes to ${files}. Nothing is written until you apply them.`,
    'Review',
    changes.length === 1 ? 'Apply' : 'Apply All',
    'Reject'
  );
  const setId = changes[0].setId;
  if (choice === 'Review') await changeReview?.review(changes[0].id);
  else if (choice === 'Apply' || choice === 'Apply All') await changeReview?.applyAll(setId);
  else if (choice === 'Reject') changeReview?.rejectAll(setId);
}

/** Keeps history and the sidebar in step with Apply and Reject. */
function recordSettled(change: ProposedChange): void {
  responseHistory.forEach((entry, index) => {
    const summary = entry.changes?.find((c) => c.id === change.id);
    if (!summary) return;
    summary.status = change.status;
    chatViewProvider?.updateEntry(index);
  });
  persistState();
  void vscode.commands.executeCommand('setContext', 'localCodeAssistant.hasPendingChanges', changeStore.pending().length > 0);
}

/**
 * Runs a request with a cancellable notification and the sidebar's live view.
 * One request at a time: the agent runs one model, and Ollama one generation.
 */
async function runWithProgress(
  title: string,
  query: string,
  output: vscode.OutputChannel,
  overrides?: QueryOverrides,
  includeSelection = true
): Promise<QueryResult | undefined> {
  if (activeRequest) {
    vscode.window.showWarningMessage('The assistant is still working on a request. Stop it first.');
    return undefined;
  }
  const controller = new AbortController();
  activeRequest = controller;
  ollamaStatus?.setBusy(true);
  chatViewProvider?.startLive(query);
  chatViewProvider?.setStatus('Running...');
  try {
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: true },
      (progress, token) => {
        token.onCancellationRequested(() => controller.abort());
        return runQuery(
          query,
          output,
          controller.signal,
          {
            onStep: (text) => {
              progress.report({ message: text });
              chatViewProvider?.liveStep(text);
            },
            onText: (delta) => chatViewProvider?.liveText(delta)
          },
          overrides,
          includeSelection
        );
      }
    );
    chatViewProvider?.endLive();
    if (result) {
      chatViewProvider?.addResponse(result);
      chatViewProvider?.setStatus('Ready');
      if (result.changeSetId) {
        void vscode.commands.executeCommand('setContext', 'localCodeAssistant.hasPendingChanges', true);
        void offerReview(changeStore.inSet(result.changeSetId));
      }
    } else {
      chatViewProvider?.setStatus(controller.signal.aborted ? 'Stopped' : 'Ready');
    }
    return result;
  } catch (error) {
    chatViewProvider?.endLive();
    chatViewProvider?.setStatus(`Error: ${errorMessage(error)}`);
    vscode.window.showErrorMessage(errorMessage(error));
    return undefined;
  } finally {
    activeRequest = undefined;
    ollamaStatus?.setBusy(false);
  }
}

export function activate(context: vscode.ExtensionContext) {
  extContext = context;
  loadState();
  const outputChannel = vscode.window.createOutputChannel('Local Code Assistant');
  changeReview = new ChangeReview(changeStore, (line) => outputChannel.appendLine(line));
  changeReview.register(context);
  changeStore.onDidSettle(recordSettled);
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
      tipsVisible: data.tipsVisible ?? formState.tipsVisible
    };
    persistState();
    ollamaStatus?.render();
    await runWithProgress('Local Code Assistant', prompt, outputChannel, {
      strategy: data.strategy,
      model: data.model,
      temperature: data.temperature,
      contexts: data.contexts
    });
  };

  // Opening the sidebar starts the agent, so the model loads while the user types.
  const prepareAgent = () => {
    const config = getConfig();
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return;
    void getAgent(outputChannel, config.workingDirectory || folder.uri.fsPath).prepare();
  };

  const workspaceFiles = new WorkspaceFiles();
  chatViewProvider = new ChatViewProvider(context.extensionUri, handleSubmit, prepareAgent, workspaceFiles);
  ollamaStatus = new OllamaStatusBar(currentModel, ollamaUrl);
  ollamaStatus.onDidChange((status) => {
    chatViewProvider?.setModels(status.state === 'online' ? status.models.map((m) => m.name) : []);
  });
  context.subscriptions.push(
    ollamaStatus,
    vscode.commands.registerCommand('localCodeAssistant.selectModel', selectModel),
    workspaceFiles,
    vscode.window.registerWebviewViewProvider('localCodeAssistant.history', chatViewProvider)
  );

  // A prompt passed as the argument (from a keybinding or a test) skips the input box.
  const runQueryCommand = vscode.commands.registerCommand('localCodeAssistant.runQuery', async (prompt?: unknown) => {
    const query =
      typeof prompt === 'string' && prompt.trim()
        ? prompt
        : await vscode.window.showInputBox({
            prompt: 'Ask the local coding assistant',
            placeHolder: "e.g. Create a file called hello.py that prints 'Hello'",
            ignoreFocusOut: true
          });
    return query ? runWithProgress('Local Code Assistant', query, outputChannel) : undefined;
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
    await runWithProgress('Local Code Assistant (Selection)', query, outputChannel, undefined, false);
  });

  // The agent process holds the folder and these settings: start a new one when they change.
  const restartingSettings = ['pythonPath', 'workingDirectory', 'allowCommands', 'ollamaUrl'].map(
    (key) => `localCodeAssistant.${key}`
  );
  const configWatcher = vscode.workspace.onDidChangeConfiguration((event) => {
    if (restartingSettings.some((key) => event.affectsConfiguration(key))) {
      void resetAgent(outputChannel, 'the settings changed');
    }
    if (event.affectsConfiguration('localCodeAssistant.ollamaUrl') || event.affectsConfiguration('localCodeAssistant.model')) {
      void ollamaStatus?.refresh();
    }
  });
  const folderWatcher = vscode.workspace.onDidChangeWorkspaceFolders(() => {
    void resetAgent(outputChannel, 'the workspace folders changed');
  });

  const openPanelCommand = vscode.commands.registerCommand('localCodeAssistant.openPanel', async () => {
    if (!chatViewProvider) {
      vscode.window.showInformationMessage('Sidebar not ready yet.');
      return;
    }
    chatViewProvider.reveal();
  });

  context.subscriptions.push(
    runQueryCommand,
    runSelectionCommand,
    openPanelCommand,
    configWatcher,
    folderWatcher,
    outputChannel
  );
}

/** Stops the agent process when the window closes. */
export async function deactivate(): Promise<void> {
  activeRequest?.abort();
  await agent?.dispose();
  agent = undefined;
}

class ChatViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private currentStatus = statusMessage;
  private models: string[] = [];
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly submitHandler: (data: FormMessage) => void,
    private readonly onOpen: () => void,
    private readonly files: WorkspaceFiles
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView) {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')]
    };
    webviewView.webview.html = this.getHtml(webviewView.webview);
    this.postState();
    this.replayLive();
    this.onOpen();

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
        case 'stop':
          activeRequest?.abort();
          return;
        case 'selectModel':
          await selectModel();
          return;
        case 'setModel':
          setModel(message.model, false);
          return;
        case 'searchFiles': {
          const matches = await this.files.search(message.query);
          this.post({
            command: 'fileMatches',
            requestId: message.requestId,
            items: matches.map(({ path, positions }) => ({ path, positions }))
          });
          return;
        }
        case 'reviewChange':
          await changeReview?.review(message.id);
          return;
        case 'applyChange':
          await changeReview?.apply(message.id);
          return;
        case 'rejectChange':
          changeReview?.reject(message.id);
          return;
        case 'openChange':
          await changeReview?.open(message.id);
          return;
        case 'applyAll':
          await changeReview?.applyAll(message.setId);
          return;
        case 'rejectAll':
          changeReview?.rejectAll(message.setId);
          return;
        case 'clearHistory': {
          if (!responseHistory.length) return;
          const choice = await vscode.window.showWarningMessage(
            `Clear all ${responseHistory.length} answers from the history?`,
            { modal: true },
            'Clear'
          );
          if (choice !== 'Clear') return;
          responseHistory.splice(0, responseHistory.length);
          persistState();
          this.post({ command: 'setEntries', html: renderHistory(responseHistory) });
          return;
        }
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

  /** What the live view shows, kept so that a sidebar opened mid-request can catch up. */
  private live?: { prompt: string; steps: string[]; text: string };

  startLive(prompt: string) {
    this.live = { prompt, steps: [], text: '' };
    this.view?.webview.postMessage({ command: 'live', state: 'start', prompt });
  }

  liveStep(text: string) {
    this.live?.steps.push(text);
    this.view?.webview.postMessage({ command: 'live', state: 'step', text });
  }

  liveText(delta: string) {
    if (this.live) this.live.text += delta;
    this.view?.webview.postMessage({ command: 'live', state: 'text', delta });
  }

  endLive() {
    this.live = undefined;
    this.view?.webview.postMessage({ command: 'live', state: 'end' });
  }

  private replayLive() {
    if (!this.live || !this.view) return;
    const { webview } = this.view;
    webview.postMessage({ command: 'live', state: 'start', prompt: this.live.prompt });
    for (const text of this.live.steps) webview.postMessage({ command: 'live', state: 'step', text });
    if (this.live.text) webview.postMessage({ command: 'live', state: 'text', delta: this.live.text });
  }

  private postState() {
    this.post({ command: 'hydrate', formState, status: this.currentStatus });
    this.post({ command: 'models', names: this.models });
  }

  /** Fills the sidebar's list of installed models. */
  setModels(names: string[]) {
    this.models = names;
    this.post({ command: 'models', names });
  }

  /** Puts a model chosen elsewhere into the sidebar's field, leaving the rest of the form alone. */
  showModel(model: string) {
    this.post({ command: 'model', model });
  }
  setStatus(status: string) {
    this.currentStatus = status;
    this.post({ command: 'status', text: status });
  }

  private post(message: object) {
    void this.view?.webview.postMessage(message);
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

  /** Adds an answer at the top; rebuilds the list only when old answers drop off. */
  addResponse(result: QueryResult) {
    responseHistory.push(result);
    const trimmed = responseHistory.length > MAX_HISTORY;
    if (trimmed) responseHistory.splice(0, responseHistory.length - MAX_HISTORY);
    persistState();
    if (trimmed) {
      this.post({ command: 'setEntries', html: renderHistory(responseHistory) });
    } else {
      const index = responseHistory.length - 1;
      this.post({ command: 'addEntry', html: renderEntry(result, index) });
    }
  }

  /** Redraws one answer, for example when one of its changes was applied. */
  updateEntry(index: number) {
    const entry = responseHistory[index];
    if (entry) this.post({ command: 'replaceEntry', index, html: renderEntry(entry, index) });
  }

  reveal() {
    this.view?.show?.(true);
  }
}
