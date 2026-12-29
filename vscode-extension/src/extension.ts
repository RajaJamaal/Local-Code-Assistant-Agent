import * as cp from 'child_process';
import * as vscode from 'vscode';
import { AgentClient } from './lib/agentClient';
import { ChangeStore, ProposedChange, summarize } from './lib/changes';
import { formatContext, notesIn, referencesIn, ResolvedReference, Selection } from './lib/context';
import { expandEnv } from './lib/env';
import { describeEvent } from './lib/events';
import { createNonce, MODE_HINTS, renderEntry, renderHistory, renderWebviewHtml } from './lib/html';
import { parseWebviewMessage } from './lib/messages';
import { classifyFailure, Outcome, outcomeAnnouncement, OutcomeAction } from './lib/outcome';
import { modelPicks, resolveOllamaUrl } from './lib/ollama';
import { EXCLUDE_GLOB } from './lib/pathIndex';
import { resolveInsideRoot } from './lib/paths';
import { ApprovalRequestedParams, ChatEventParams, Strategy } from './lib/protocol';
import { approvalDetail, CommandOrigin } from './lib/quote';
import { loadState as readState, reconcileChanges, retiredSettingsNote, saveState } from './lib/state';
import { Timeline, TimelineStep, TimelineUpdate } from './lib/timeline';
import { FormMessage, FormState, isMode, Mode, QueryResult, STRATEGIES } from './lib/types';
import { OllamaStatusBar } from './ollamaStatus';
import { ProposalFiles } from './proposals';
import { ChangeReview } from './review';
import { WorkspaceFiles } from './workspaceFiles';

interface QueryOverrides {
  strategy?: string;
  model?: string;
  contexts?: string[];
  temperature?: number;
  mode?: Mode;
}

const responseHistory: QueryResult[] = [];
let chatViewProvider: ChatViewProvider | undefined;
let formState: FormState = {
  prompt: '',
  contexts: [],
  model: 'qwen3:4b',
  mode: 'edit'
};
const MAX_HISTORY = 20;
const VIEW_ID = 'localCodeAssistant.history';
let extContext: vscode.ExtensionContext;

/** Changes proposed by the agent, waiting for Apply or Reject (ADR-0006). */
const changeStore = new ChangeStore();
let changeReview: ChangeReview | undefined;
/** Saves the proposals in the workspace's storage, so that a reload keeps them (ADR-0023). */
let proposalFiles: ProposalFiles | undefined;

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
    /** Advanced: the evaluation measures 0.1 only (ADR-0027). */
    temperature: config.get<number>('temperature', 0.1),
    model: config.get<string>('model', 'qwen3:4b'),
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
  if (pick) setModel(pick.name);
}

/** Uses `mode` for this workspace's next requests (ADR-0024); `fromCommand` also updates the sidebar. */
function setMode(mode: Mode, fromCommand: boolean): void {
  formState.mode = mode;
  persistState();
  if (fromCommand) chatViewProvider?.showMode(mode);
}

/**
 * The `setMode` command: the mode given as its argument (from a keybinding or a test),
 * or the one chosen in a quick pick. Resolves to the mode in use afterwards.
 */
async function chooseMode(mode?: unknown): Promise<Mode> {
  if (isMode(mode)) {
    setMode(mode, true);
    return mode;
  }
  const picks: (vscode.QuickPickItem & { mode: Mode })[] = [
    { label: 'Ask', description: MODE_HINTS.ask, mode: 'ask' },
    { label: 'Edit', description: MODE_HINTS.edit, mode: 'edit' }
  ];
  const pick = await vscode.window.showQuickPick(picks, {
    title: 'Mode for this workspace',
    placeHolder: `In use: ${formState.mode === 'ask' ? 'Ask' : 'Edit'}`
  });
  if (pick) setMode(pick.mode, true);
  return formState.mode;
}

/** Uses `model` for the next requests, and shows it under the composer and in the status bar. */
function setModel(model: string): void {
  formState.model = model;
  persistState();
  ollamaStatus?.render();
  chatViewProvider?.showModel(model);
}

function persistState() {
  if (!extContext) return;
  void saveState(extContext.globalState, extContext.workspaceState, formState, responseHistory);
}

/**
 * Reads the saved form and this workspace's history. Returns what to tell the
 * user when the sidebar had saved tool calling or a temperature that the
 * settings now replace (ADR-0027); saving drops those values, so it is said once.
 * The settings are not written for the user: a saved `native` is the strategy
 * ADR-0002 records as unreliable, and the user decides what goes in settings.json.
 */
function loadState(): string | undefined {
  if (!extContext) return undefined;
  const saved = readState(extContext.globalState, extContext.workspaceState, MAX_HISTORY);
  formState = { ...formState, ...saved.form, prompt: '', contexts: [] };
  responseHistory.splice(0, responseHistory.length, ...saved.history);
  const { strategy, temperature } = getConfig();
  return retiredSettingsNote(saved.retired, { strategy, temperature });
}

/** Shows Stop in the view's title bar and the Command Palette only while a request runs. */
function setRunning(running: boolean): void {
  void vscode.commands.executeCommand('setContext', 'localCodeAssistant.running', running);
}

/**
 * Clears this workspace's history after asking, and says how many proposed
 * changes that are not applied it discards. Resolves to whether it cleared.
 */
async function clearHistory(): Promise<boolean> {
  if (!responseHistory.length) return false;
  const waiting = changeStore.pending().length;
  const choice = await vscode.window.showWarningMessage(
    `Clear all ${responseHistory.length} answers from the history?`,
    {
      modal: true,
      detail: waiting
        ? `${waiting === 1 ? 'A proposed change that is' : `${waiting} proposed changes that are`} not applied will be discarded.`
        : undefined
    },
    'Clear'
  );
  if (choice !== 'Clear') return false;
  responseHistory.splice(0, responseHistory.length);
  persistState();
  forgetDroppedSets();
  chatViewProvider?.redrawHistory();
  return true;
}

/** Shows Apply All and Reject All in the Command Palette only while a change waits. */
function updatePendingContext(): void {
  void vscode.commands.executeCommand('setContext', 'localCodeAssistant.hasPendingChanges', changeStore.pending().length > 0);
}

/** Whether Undo apply can restore something in a set: the store still holds what it replaced. */
const canUndo = (setId: string): boolean => changeStore.canUndo(setId);

/** The change sets the history still shows. */
function setsInHistory(): Set<string> {
  return new Set(responseHistory.flatMap((entry) => (entry.changeSetId ? [entry.changeSetId] : [])));
}

/** Forgets the proposals of answers no longer in the history, and deletes their files. */
function forgetDroppedSets(): void {
  const kept = setsInHistory();
  for (const setId of changeStore.setIds()) {
    if (kept.has(setId)) continue;
    changeStore.forget(setId);
    void proposalFiles?.remove(setId);
  }
  updatePendingContext();
}

/**
 * Restores the proposals saved before a reload, and brings the history in line with
 * them (ADR-0023). A set whose answer the history has lost puts the answer back; a set
 * without one is deleted, since no card could show it.
 */
async function restoreProposals(output: vscode.OutputChannel): Promise<void> {
  const config = getConfig();
  const roots = [...(vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath), config.workingDirectory];
  const restored = (await proposalFiles?.restore(roots.filter(Boolean))) ?? [];
  const shown = setsInHistory();
  let historyChanged = false;
  for (const set of restored) {
    if (shown.has(set.setId) || !set.entry) continue;
    responseHistory.push(set.entry);
    historyChanged = true;
  }
  if (historyChanged) {
    responseHistory.sort((a, b) => a.timestamp - b.timestamp);
    responseHistory.splice(0, Math.max(0, responseHistory.length - MAX_HISTORY));
  }
  forgetDroppedSets();
  if (restored.length) {
    output.appendLine(`[review] Restored ${restored.length} proposed change ${restored.length === 1 ? 'set' : 'sets'}.`);
  }
  if (reconcileChanges(responseHistory, (id) => changeStore.get(id)?.status) || historyChanged) persistState();
  changeReview?.refresh(changeStore.pending());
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

/**
 * Ask before the agent runs a command (ADR-0008). Only an explicit Run
 * approves it. `origin` names the request and the step that asked (ADR-0026).
 */
async function approveCommand(request: ApprovalRequestedParams, origin?: CommandOrigin): Promise<boolean> {
  const choice = await vscode.window.showWarningMessage(
    'The Local Code Assistant wants to run a command.',
    { modal: true, detail: approvalDetail(request.command, request.cwd, origin) },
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
  onEvent(event: ChatEventParams): void;
  onText(delta: string): void;
  /** Ask the user about a command this request wants to run. */
  approve(request: ApprovalRequestedParams): Promise<boolean>;
}

/** What one request runs with: the folder, the model, the mode and the context entries. */
interface RequestSettings {
  cwd: string;
  root: string;
  strategy: string;
  model: string;
  temperature?: number;
  mode: Mode;
  contexts: string[];
}

/** How a request ended, before it becomes a history entry. */
type RunResult =
  | { outcome: 'answered'; result: QueryResult }
  | { outcome: 'stopped' }
  | { outcome: 'failed'; error: string; code?: string };

/** The settings for a request, or undefined, after saying why, when no folder is open. */
function requestSettings(overrides?: QueryOverrides): RequestSettings | undefined {
  const config = getConfig();
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (!workspaceFolder) {
    vscode.window.showErrorMessage('Open a folder before running the assistant: it works on the files in that folder.');
    return undefined;
  }
  return {
    cwd: config.workingDirectory ? config.workingDirectory : workspaceFolder.uri.fsPath,
    root: workspaceFolder.uri.fsPath,
    strategy: overrides?.strategy ?? config.strategy,
    model: overrides?.model ?? formState.model ?? config.model,
    temperature: overrides?.temperature ?? config.temperature,
    mode: overrides?.mode ?? (isMode(formState.mode) ? formState.mode : 'edit'),
    contexts: overrides?.contexts ?? formState.contexts ?? []
  };
}

/** Runs one request. An error the agent client raises (it cannot start, or it died) is thrown. */
async function runQuery(
  query: string,
  settings: RequestSettings,
  output: vscode.OutputChannel,
  signal: AbortSignal,
  callbacks: QueryCallbacks,
  includeSelection = true
): Promise<RunResult> {
  const { cwd, strategy, model, temperature, mode, contexts } = settings;
  const context = await buildContext(contexts, query, settings.root, includeSelection);
  output.appendLine(
    `Request: ${model}, ${strategy} tool calling, ${mode === 'ask' ? 'Ask' : 'Edit'} mode, ` +
      `${Buffer.byteLength(context, 'utf8')} bytes of context.`
  );

  const result = await getAgent(output, cwd).chat(
    {
      prompt: query,
      context: context || undefined,
      model,
      strategy: asStrategy(strategy),
      temperature,
      // Edit is the server's default, and an older server rejects the field (docs/protocol.md).
      ...(mode === 'ask' ? { mode } : {})
    },
    {
      onText: callbacks.onText,
      onEvent: (event) => {
        const line = describeEvent(event);
        if (line) output.appendLine(line);
        callbacks.onEvent(event);
      },
      approve: callbacks.approve
    },
    signal
  );
  output.appendLine(`[done] success=${result.success} steps=${result.steps} in ${result.elapsedSeconds} s`);
  if (result.cancelled) return { outcome: 'stopped' };
  if (!result.success) {
    return { outcome: 'failed', error: result.error ?? 'The agent failed without saying why.', code: result.errorCode };
  }
  const response = result.response ?? '';
  output.appendLine(response);
  const problems = result.problems ?? [];
  const proposed = changeStore.add(cwd, result.changes, problems);
  return {
    outcome: 'answered',
    result: {
      response,
      outcome: 'answered',
      cwd,
      filePath: result.filesWritten[0],
      timestamp: Date.now(),
      prompt: query,
      contexts: contexts.length ? contexts : undefined,
      strategy,
      mode,
      model,
      temperature,
      steps: result.steps,
      elapsedSeconds: result.elapsedSeconds,
      changes: proposed.length ? proposed.map(summarize) : undefined,
      changeSetId: proposed[0]?.setId,
      problems: proposed.length && problems.length ? problems : undefined,
      usage: {
        promptTokens: result.usage.inputTokens,
        completionTokens: result.usage.outputTokens,
        totalTokens: result.usage.totalTokens
      }
    }
  };
}

/** The history entry for a run, whatever its outcome (UX-1). */
function historyEntry(
  run: RunResult,
  query: string,
  settings: RequestSettings,
  timeline: Timeline,
  startedAt: number
): QueryResult {
  const runFacts = { timeline: [...timeline.steps], timings: [...timeline.timings] };
  if (run.outcome === 'answered') return { ...run.result, ...runFacts };
  return {
    response: '',
    outcome: run.outcome,
    error: run.outcome === 'failed' ? run.error : undefined,
    failure: run.outcome === 'failed' ? classifyFailure(run.error, run.code) : undefined,
    cwd: settings.cwd,
    timestamp: Date.now(),
    prompt: query,
    contexts: settings.contexts.length ? settings.contexts : undefined,
    strategy: settings.strategy,
    mode: settings.mode,
    model: settings.model,
    temperature: settings.temperature,
    steps: timeline.modelSteps,
    elapsedSeconds: Math.round((Date.now() - startedAt) / 100) / 10,
    ...runFacts
  };
}

/** Tells the user about proposed changes, with the first steps one click away. */
async function offerReview(changes: ProposedChange[]): Promise<void> {
  const files = changes.length === 1 ? changes[0].path : `${changes.length} files`;
  const count = changeStore.problemsOf(changes[0].setId).length;
  const problems = count ? `, which leave ${count === 1 ? 'a problem' : `${count} problems`} in the code` : '';
  const choice = await vscode.window.showInformationMessage(
    `The assistant proposes changes to ${files}${problems}. Nothing is written until you apply them.`,
    'Review',
    changes.length === 1 ? 'Apply' : 'Apply All',
    'Reject'
  );
  const setId = changes[0].setId;
  if (choice === 'Review') await changeReview?.review(changes[0].id);
  else if (choice === 'Apply' || choice === 'Apply All') await changeReview?.applyAll(setId);
  else if (choice === 'Reject') changeReview?.rejectAll(setId);
}

/** Keeps history, the sidebar and the saved proposals in step with Apply, Reject and Undo apply. */
function recordStatus(change: ProposedChange): void {
  responseHistory.forEach((entry, index) => {
    const summary = entry.changes?.find((c) => c.id === change.id);
    if (!summary) return;
    summary.status = change.status;
    chatViewProvider?.updateEntry(index);
  });
  persistState();
  void proposalFiles?.save(change.setId);
  updatePendingContext();
}

/**
 * Runs a request as a timeline in the sidebar (ADR-0016), and keeps it in the
 * history whether it answers, fails or is stopped. Progress shows on the view
 * while it is visible; a notification appears only when it is not (UX-13).
 * One request at a time: the agent runs one model, and Ollama one generation.
 * Resolves to the result of an answered request, otherwise undefined.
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
  const settings = requestSettings(overrides);
  if (!settings) return undefined;
  const controller = new AbortController();
  activeRequest = controller;
  const timeline = new Timeline();
  const startedAt = Date.now();
  const show = (update: TimelineUpdate | undefined) => {
    if (update) chatViewProvider?.liveUpdate(update);
  };
  ollamaStatus?.setBusy(true);
  setRunning(true);
  chatViewProvider?.startLive(query, startedAt, timeline.action);
  const inView = chatViewProvider?.visible ?? false;
  let run: RunResult;
  try {
    run = await vscode.window.withProgress(
      inView
        ? { location: { viewId: VIEW_ID } }
        : { location: vscode.ProgressLocation.Notification, title, cancellable: true },
      (progress, token) => {
        token.onCancellationRequested(() => controller.abort());
        const report = (update: TimelineUpdate | undefined) => {
          if (update?.action && !inView) progress.report({ message: update.action });
          show(update);
        };
        return runQuery(
          query,
          settings,
          output,
          controller.signal,
          {
            onEvent: (event) => report(timeline.apply(event)),
            onText: (delta) => {
              show(timeline.writing());
              chatViewProvider?.liveText(delta);
            },
            // The header waits with the user, and the command's row keeps the answer (ADR-0026).
            approve: async (request) => {
              report(timeline.asking());
              let approved = false;
              try {
                approved = await approveCommand(request, { prompt: query, step: timeline.pendingStep });
              } finally {
                report(timeline.answered(approved));
              }
              return approved;
            }
          },
          includeSelection
        );
      }
    );
  } catch (error) {
    run = controller.signal.aborted ? { outcome: 'stopped' } : { outcome: 'failed', error: errorMessage(error) };
  } finally {
    activeRequest = undefined;
    ollamaStatus?.setBusy(false);
    setRunning(false);
  }

  const entry = historyEntry(run, query, settings, timeline, startedAt);
  const outcome: Outcome = run.outcome;
  chatViewProvider?.endLive(outcomeAnnouncement(outcome, entry.error, entry.changes?.length ?? 0));
  chatViewProvider?.addResponse(entry);
  if (run.outcome === 'answered' && entry.changeSetId) {
    updatePendingContext();
    // Saved before the request resolves, so that a reload straight after keeps it.
    await proposalFiles?.save(entry.changeSetId);
  }
  if (!chatViewProvider?.visible) void notifyHidden(entry);
  return run.outcome === 'answered' ? entry : undefined;
}

/** When the sidebar is hidden, says how a run ended, with a way to it (UX-13). */
async function notifyHidden(entry: QueryResult): Promise<void> {
  if (entry.outcome === 'stopped') return;
  if (entry.outcome === 'failed') {
    const choice = await vscode.window.showErrorMessage(entry.error ?? 'The request failed.', 'Show');
    if (choice === 'Show') chatViewProvider?.reveal();
    return;
  }
  if (entry.changeSetId) {
    await offerReview(changeStore.inSet(entry.changeSetId));
    return;
  }
  const choice = await vscode.window.showInformationMessage('The assistant answered.', 'Show');
  if (choice === 'Show') chatViewProvider?.reveal();
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  extContext = context;
  const retiredNote = loadState();
  const outputChannel = vscode.window.createOutputChannel('Local Code Assistant');
  const log = (line: string) => outputChannel.appendLine(line);
  if (retiredNote) {
    log(`[local-code-assistant] ${retiredNote}`);
    persistState();
    void vscode.window.showInformationMessage(retiredNote, 'Open Settings').then((choice) => {
      if (choice === 'Open Settings') void vscode.commands.executeCommand('workbench.action.openSettings', 'localCodeAssistant');
    });
  }
  changeReview = new ChangeReview(changeStore, log);
  changeReview.register(context);
  changeStore.onDidChangeStatus(recordStatus);
  proposalFiles = new ProposalFiles(
    context.storageUri ? vscode.Uri.joinPath(context.storageUri, 'proposals') : undefined,
    changeStore,
    (setId) => responseHistory.find((entry) => entry.changeSetId === setId),
    log
  );
  // Before the sidebar is drawn, so that it shows the restored changes as waiting.
  await restoreProposals(outputChannel);
  outputChannel.appendLine('[local-code-assistant] Extension activated');

  formState.model = formState.model || getConfig().model;

  const handleSubmit = async (data: FormMessage) => {
    const prompt = data.prompt?.trim();
    if (!prompt) {
      vscode.window.showWarningMessage('Please enter a prompt.');
      return;
    }

    formState = {
      ...formState,
      prompt,
      contexts: data.contexts ?? formState.contexts ?? [],
      mode: data.mode ?? formState.mode
    };
    persistState();
    await runWithProgress('Local Code Assistant', prompt, outputChannel, { mode: data.mode, contexts: data.contexts });
  };

  // Opening the sidebar starts the agent, so the model loads while the user types.
  const prepareAgent = () => {
    const config = getConfig();
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return;
    void getAgent(outputChannel, config.workingDirectory || folder.uri.fsPath).prepare();
  };

  // The buttons on a failed or stopped run's card (UX-1).
  const handleOutcome = async (action: OutcomeAction, index: number) => {
    const entry = responseHistory[index];
    if (!entry) return;
    switch (action) {
      case 'runAgain':
        // The same prompt, context entries, settings and mode; the editor's current selection is not added.
        await runWithProgress(
          'Local Code Assistant',
          entry.prompt,
          outputChannel,
          {
            strategy: entry.strategy,
            model: entry.model,
            temperature: entry.temperature,
            mode: isMode(entry.mode) ? entry.mode : 'edit',
            contexts: entry.contexts ?? []
          },
          false
        );
        return;
      case 'editPrompt':
        chatViewProvider?.setPrompt(entry.prompt, entry.contexts ?? []);
        return;
      case 'checkOllama': {
        const status = await ollamaStatus?.refresh();
        chatViewProvider?.noteOnCard(
          index,
          status?.state === 'online' ? 'Ollama is running: choose Run again.' : 'Ollama is still not reachable.'
        );
        return;
      }
      case 'chooseModel':
        await selectModel();
        return;
      case 'openPythonSetting':
        await vscode.commands.executeCommand('workbench.action.openSettings', 'localCodeAssistant.pythonPath');
        return;
      case 'showOutput':
        outputChannel.show(true);
        return;
    }
  };

  const workspaceFiles = new WorkspaceFiles();
  chatViewProvider = new ChatViewProvider(context.extensionUri, handleSubmit, handleOutcome, prepareAgent, workspaceFiles);
  ollamaStatus = new OllamaStatusBar(currentModel, ollamaUrl);
  context.subscriptions.push(
    ollamaStatus,
    vscode.commands.registerCommand('localCodeAssistant.selectModel', selectModel),
    vscode.commands.registerCommand('localCodeAssistant.setMode', chooseMode),
    // In the view's title bar (UX-9). Clear history resolves to whether it cleared.
    vscode.commands.registerCommand('localCodeAssistant.clearHistory', clearHistory),
    vscode.commands.registerCommand('localCodeAssistant.stop', () => activeRequest?.abort()),
    workspaceFiles,
    vscode.window.registerWebviewViewProvider(VIEW_ID, chatViewProvider)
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
  await Promise.all([agent?.dispose(), proposalFiles?.flush()]);
  agent = undefined;
}

class ChatViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly submitHandler: (data: FormMessage) => void,
    private readonly outcomeHandler: (action: OutcomeAction, index: number) => Promise<void>,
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
        case 'outcomeAction':
          await this.outcomeHandler(message.action, message.index);
          return;
        case 'selectModel':
          await selectModel();
          return;
        case 'setMode':
          setMode(message.mode, false);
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
        case 'undoApply':
          await changeReview?.undoApply(message.setId);
          return;
        case 'copy': {
          const entry = responseHistory[message.index];
          if (!entry) return;
          await vscode.env.clipboard.writeText(entry.response);
          this.post({ command: 'copied', index: message.index });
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
  private live?: { prompt: string; startedAt: number; action: string; steps: TimelineStep[]; text: string };

  /** Whether the sidebar is on screen; when it is not, runs report through notifications. */
  get visible(): boolean {
    return this.view?.visible ?? false;
  }

  startLive(prompt: string, startedAt: number, action: string) {
    this.live = { prompt, startedAt, action, steps: [], text: '' };
    this.post({ command: 'live', state: 'start', prompt, startedAt, action });
  }

  /** A timeline row added or updated, or a new current action. */
  liveUpdate(update: TimelineUpdate) {
    if (update.step) {
      if (this.live) this.live.steps[update.step.index] = { ...update.step.step };
      this.post({ command: 'live', state: 'step', index: update.step.index, step: update.step.step });
    }
    if (update.action) {
      if (this.live) this.live.action = update.action;
      this.post({ command: 'live', state: 'action', text: update.action });
    }
  }

  liveText(delta: string) {
    if (this.live) this.live.text += delta;
    this.post({ command: 'live', state: 'text', delta });
  }

  /** Hides the live view; `announce` is what a screen reader hears (UX-4). */
  endLive(announce: string) {
    this.live = undefined;
    this.post({ command: 'live', state: 'end', announce });
  }

  /** Puts a run's prompt and context entries back in the form, for Edit prompt. */
  setPrompt(prompt: string, contexts: string[]) {
    this.reveal();
    this.post({ command: 'setPrompt', prompt, contexts });
  }

  private replayLive() {
    if (!this.live || !this.view) return;
    const { prompt, startedAt, action, steps, text } = this.live;
    this.post({ command: 'live', state: 'start', prompt, startedAt, action, replay: true });
    steps.forEach((step, index) => this.post({ command: 'live', state: 'step', index, step }));
    if (text) this.post({ command: 'live', state: 'text', delta: text });
  }

  private postState() {
    this.post({ command: 'hydrate', formState });
  }

  /** Shows the model in use on the label under the composer. */
  showModel(model: string) {
    this.post({ command: 'model', model });
  }

  /** Puts the result of a card's own button, such as Check again, on the card (UX-1). */
  noteOnCard(index: number, text: string) {
    this.post({ command: 'outcomeNote', index, text });
  }

  /** Draws the whole history again, for example after it was cleared. */
  redrawHistory() {
    this.post({ command: 'setEntries', html: renderHistory(responseHistory, canUndo) });
  }

  /** Shows a mode chosen elsewhere on the sidebar's toggle. */
  showMode(mode: Mode) {
    this.post({ command: 'mode', mode });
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
      canUndo,
      form: formState,
      defaultModel: config.model
    });
  }

  /** Adds an answer at the end of the transcript; rebuilds it only when old answers drop off. */
  addResponse(result: QueryResult) {
    responseHistory.push(result);
    const trimmed = responseHistory.length > MAX_HISTORY;
    if (trimmed) responseHistory.splice(0, responseHistory.length - MAX_HISTORY);
    persistState();
    if (trimmed) {
      forgetDroppedSets();
      this.post({ command: 'setEntries', html: renderHistory(responseHistory, canUndo) });
    } else {
      const index = responseHistory.length - 1;
      this.post({ command: 'addEntry', html: renderEntry(result, index, canUndo) });
    }
  }

  /** Redraws one answer, for example when one of its changes was applied. */
  updateEntry(index: number) {
    const entry = responseHistory[index];
    if (entry) this.post({ command: 'replaceEntry', index, html: renderEntry(entry, index, canUndo) });
  }

  reveal() {
    this.view?.show?.(true);
  }
}
