"use strict";
// import * as vscode from 'vscode';
// import * as cp from 'child_process';
// import * as path from 'path';
// import * as fs from 'fs';
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
// interface QueryResult {
//   response: string;
//   cwd: string;
//   filePath?: string;
//   timestamp: number;
//   prompt: string;
//   contexts?: string[];
//   backend: string;
//   model: string;
//   temperature?: number;
//   mode: string;
//   usage?: {
//     promptTokens?: number;
//     completionTokens?: number;
//     totalTokens?: number;
//   };
// }
// interface QueryOverrides {
//   backend?: string;
//   model?: string;
//   contexts?: string[];
//   temperature?: number;
//   mode?: string;
//   includeHistory?: boolean;
// }
// interface FormMessage {
//   prompt: string;
//   contexts?: string[];
//   backend?: string;
//   model?: string;
//   temperature?: number;
//   mode?: string;
//   includeHistory?: boolean;
// }
// interface FormState {
//   prompt: string;
//   contexts: string[];
//   backend: string;
//   model: string;
//   temperature: number;
//   mode: string;
//   includeHistory: boolean;
// }
// interface PersistedState {
//   form: FormState;
//   history: QueryResult[];
// }
// const responseHistory: QueryResult[] = [];
// let chatViewProvider: ChatViewProvider | undefined;
// let formState: FormState = {
//   prompt: '',
//   contexts: [],
//   backend: 'langgraph',
//   model: 'phi4-mini:3.8b',
//   temperature: 0.1,
//   mode: 'assistant',
//   includeHistory: false
// };
// const MAX_HISTORY = 20;
// const STORAGE_KEY = 'localCodeAssistant.state.v2';
// let extContext: vscode.ExtensionContext;
// function getConfig() {
//   const config = vscode.workspace.getConfiguration('localCodeAssistant');
//   const pythonDefault = process.platform === 'win32' ? 'python' : 'python3';
//   const resolvePython = (value: string) => {
//     if (!value) return pythonDefault;
//     // Expand patterns like ${env:VAR|fallback} anywhere in the string
//     const expanded = value.replace(/\$\{env:([^|}]+)(\|([^}]+))?\}/g, (_m, envName, _fb, fallback) => {
//       const envVal = process.env[envName];
//       return envVal && envVal.trim().length ? envVal : (fallback || pythonDefault);
//     });
//     if (expanded.includes('${env:')) {
//       // Fallback if something remained unresolved
//       return pythonDefault;
//     }
//     return expanded || pythonDefault;
//   };
//   return {
//     pythonPath: resolvePython(config.get<string>('pythonPath', pythonDefault) ?? pythonDefault),
//     cliPath: config.get<string>('cliPath', 'scripts/cli/langgraph_agent.py'),
//     backend: config.get<string>('backend', 'langgraph'),
//     model: config.get<string>('model', 'phi4-mini:3.8b'),
//     workingDirectory: config.get<string>('workingDirectory', '')
//   };
// }
// function persistState() {
//   if (!extContext) return;
//   const payload: PersistedState = {
//     form: {
//       ...formState
//     },
//     history: responseHistory
//   };
//   extContext.globalState.update(STORAGE_KEY, payload);
// }
// function loadState() {
//   if (!extContext) return;
//   const data = extContext.globalState.get<PersistedState>(STORAGE_KEY);
//   if (data) {
//     formState = {
//       ...formState,
//       ...data.form
//     };
//     responseHistory.splice(0, responseHistory.length, ...data.history.slice(-MAX_HISTORY));
//   }
// }
// function escapeHtml(value: string): string {
//   return value
//     .replace(/&/g, '&amp;')
//     .replace(/</g, '&lt;')
//     .replace(/>/g, '&gt;')
//     .replace(/"/g, '&quot;')
//     .replace(/'/g, '&#39;');
// }
// function extractFilePath(response: string): string | undefined {
//   const match = response.match(/Successfully wrote to '([^']+)'/);
//   return match ? match[1] : undefined;
// }
// async function buildAugmentedContext(
//   baseContexts: string[] | null,
//   prompt: string,
//   workspaceUri: vscode.Uri
// ): Promise<string> {
//   const pieces: string[] = [];
//   if (baseContexts && baseContexts.length) {
//     const cleaned = baseContexts.filter((c) => c && c.trim()).map((c) => c.trim());
//     if (cleaned.length) {
//       pieces.push(`User context:\n${cleaned.join('\n')}`);
//     }
//   }
//   // Include open editors (small cap)
//   const openEditors = vscode.window.visibleTextEditors;
//   for (const editor of openEditors) {
//     const doc = editor.document;
//     if (doc.isUntitled) continue;
//     const rel = vscode.workspace.asRelativePath(doc.uri, false);
//     const text = doc.getText().slice(0, 8000);
//     pieces.push(`Open file: ${rel}\n${text}`);
//   }
//   // Resolve @ references in baseContext + prompt
//   const combined = `${(baseContexts || []).join(' ')}\n${prompt}`;
//   const tokens = Array.from(new Set((combined.match(/@[^\s]+/g) || []).map((t) => t.slice(1))));
//   for (const token of tokens) {
//     const target = vscode.Uri.joinPath(workspaceUri, token);
//     try {
//       const stat = await vscode.workspace.fs.stat(target);
//       if (stat.type === vscode.FileType.File) {
//         const data = await vscode.workspace.fs.readFile(target);
//         const text = Buffer.from(data).toString('utf8').slice(0, 8000);
//         pieces.push(`@${token}:\n${text}`);
//       } else if (stat.type === vscode.FileType.Directory) {
//         const files = await vscode.workspace.findFiles(`${token}/**/*`, `${token}/{.git,node_modules,.venv}/**`, 5);
//         const rels = files.map((u) => vscode.workspace.asRelativePath(u, false));
//         pieces.push(`@${token} (folder listing):\n${rels.join('\n')}`);
//       }
//     } catch (err) {
//       // ignore missing
//     }
//   }
//   return pieces.join('\n\n');
// }
// async function runQuery(
//   query: string,
//   output: vscode.OutputChannel,
//   overrides?: QueryOverrides
// ): Promise<QueryResult | null> {
//   const config = getConfig();
//   const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
//   if (!workspaceFolder) {
//     vscode.window.showErrorMessage('Open a folder containing the Local Code Assistant project before running the command.');
//     return null;
//   }
//   const cwd = config.workingDirectory ? config.workingDirectory : workspaceFolder.uri.fsPath;
//   const resolvedCliPath = path.isAbsolute(config.cliPath) ? config.cliPath : path.join(cwd, config.cliPath);
//   if (!fs.existsSync(resolvedCliPath)) {
//     vscode.window.showErrorMessage(`LangGraph CLI not found at ${resolvedCliPath}`);
//     return null;
//   }
//   const mode = overrides?.mode ?? formState.mode ?? 'assistant';
//   const backend = mode === 'agent' ? 'langgraph' : overrides?.backend ?? formState.backend ?? config.backend;
//   const model = overrides?.model ?? formState.model ?? config.model;
//   const temperature = overrides?.temperature ?? formState.temperature;
//   const includeHistory = overrides?.includeHistory ?? formState.includeHistory;
//   let baseContexts = overrides?.contexts ?? formState.contexts;
//   if (includeHistory && responseHistory.length) {
//     const lastTurns = responseHistory.slice(-5);
//     const historyText = lastTurns
//       .map((h, idx) => {
//         const num = lastTurns.length - idx;
//         const ctx = h.contexts && h.contexts.length ? `\nContexts: ${h.contexts.join(', ')}` : '';
//         return `Turn ${num}\nUser: ${h.prompt}${ctx}\nAssistant: ${h.response}`;
//       })
//       .join('\n\n');
//     baseContexts = [`Chat history:\n${historyText}`, ...baseContexts];
//   }
//   const augmentedContext = await buildAugmentedContext(baseContexts, query, workspaceFolder.uri);
//   const args = [resolvedCliPath, '--backend', backend, '--model', model, '--json'];
//   if (typeof temperature === 'number') args.push('--temperature', temperature.toString());
//   if (augmentedContext && augmentedContext.trim()) args.push('--context', augmentedContext);
//   args.push(query);
//   output.appendLine(`Running local agent (${backend}) with model '${model}'...`);
//   output.appendLine(`Python: ${config.pythonPath}`);
//   output.appendLine(`Resolved CLI: ${resolvedCliPath}`);
//   output.appendLine(`CWD: ${cwd}`);
//   output.appendLine(`Args: ${JSON.stringify(args)}`);
//   output.appendLine(`Context bytes: ${Buffer.byteLength(augmentedContext || '', 'utf8')}, prompt len: ${query.length}`);
//   return new Promise<QueryResult>((resolve, reject) => {
//     const start = Date.now();
//     const timeoutMs = 60000;
//     const child = cp.spawn(config.pythonPath, args, { cwd });
//     let stdout = '';
//     let stderr = '';
//     const timer = setTimeout(() => {
//       output.appendLine(`[timeout] No response after ${timeoutMs / 1000}s, killing process.`);
//       try {
//         child.kill('SIGKILL');
//       } catch (err) {
//         // ignore
//       }
//     }, timeoutMs);
//     child.on('error', (err) => {
//       clearTimeout(timer);
//       output.appendLine(`[spawn-error] ${String(err)}`);
//       reject(err);
//     });
//     child.stdout.on('data', (data) => {
//       stdout += data.toString();
//       output.appendLine(`[stdout] ${data.toString().slice(0, 4000)}`);
//     });
//     child.stderr.on('data', (data) => {
//       const chunk = data.toString();
//       stderr += chunk;
//       output.append(chunk);
//     });
//     child.on('close', (code) => {
//       clearTimeout(timer);
//       output.appendLine(`[exit] code=${code} elapsed=${Date.now() - start}ms`);
//       if (code !== 0) {
//         const error = new Error(`Local agent exited with code ${code}`);
//         if (stderr) {
//           output.appendLine(stderr);
//         }
//         return reject(error);
//       }
//       const jsonLine = stdout.trim().split('\n').filter(Boolean).pop() ?? '';
//       try {
//         const payload = JSON.parse(jsonLine);
//         const response = payload.response ?? payload.error ?? stdout.trim();
//         const usage = payload.usage;
//         output.appendLine(response);
//         vscode.window.showInformationMessage('Local agent response received.');
//        resolve({
//          response,
//          cwd,
//          timestamp: Date.now(),
//          prompt: query,
//           contexts: baseContexts && baseContexts.length ? baseContexts : undefined,
//           backend,
//           model,
//           temperature,
//           mode,
//           usage
//         });
//       } catch (error) {
//         output.appendLine('Raw output:');
//         output.appendLine(stdout);
//         reject(new Error('Failed to parse agent output. Check the output channel for details.'));
//       }
//     });
//   });
// }
// export function activate(context: vscode.ExtensionContext) {
//   extContext = context;
//   loadState();
//   const outputChannel = vscode.window.createOutputChannel('Local Code Assistant');
//   outputChannel.appendLine('[local-code-assistant] Extension activated');
//   const baseConfig = getConfig();
//   formState.backend = formState.backend || baseConfig.backend;
//   formState.model = formState.model || baseConfig.model;
//   const handleSubmit = async (data: FormMessage) => {
//     const prompt = data.prompt?.trim();
//     if (!prompt) {
//       vscode.window.showWarningMessage('Please enter a prompt.');
//       return;
//     }
//   formState = {
//     prompt,
//     contexts: data.contexts ?? formState.contexts ?? [],
//     backend: data.backend ?? baseConfig.backend,
//     model: data.model ?? baseConfig.model,
//     temperature: typeof data.temperature === 'number' ? data.temperature : formState.temperature ?? 0.1,
//     mode: data.mode ?? formState.mode,
//     includeHistory: typeof data.includeHistory === 'boolean' ? data.includeHistory : formState.includeHistory
//   };
//     persistState();
//     try {
//       const result = await vscode.window.withProgress(
//         {
//           location: vscode.ProgressLocation.Notification,
//           title: 'Local Code Assistant',
//           cancellable: false
//         },
//         async () =>
//           runQuery(prompt, outputChannel, {
//             backend: data.backend,
//             model: data.model,
//             temperature: data.temperature,
//             contexts: data.contexts,
//             mode: data.mode
//           })
//       );
//       if (!result) return;
//       chatViewProvider?.addResponse(result);
//       outputChannel.show(true);
//     } catch (error) {
//       vscode.window.showErrorMessage(String(error));
//     }
//   };
//   chatViewProvider = new ChatViewProvider(context.extensionUri, handleSubmit);
//   context.subscriptions.push(
//     vscode.window.registerWebviewViewProvider('localCodeAssistant.history', chatViewProvider)
//   );
//   const runQueryCommand = vscode.commands.registerCommand('localCodeAssistant.runQuery', async () => {
//     const query = await vscode.window.showInputBox({
//       prompt: 'Ask the local coding assistant',
//       placeHolder: "e.g. Create a file called hello.py that prints 'Hello'",
//       ignoreFocusOut: true
//     });
//     if (!query) return;
//     try {
//       const result = await vscode.window.withProgress(
//         {
//           location: vscode.ProgressLocation.Notification,
//           title: 'Local Code Assistant',
//           cancellable: false
//         },
//         async () => runQuery(query, outputChannel)
//       );
//       if (!result) return;
//       chatViewProvider?.addResponse(result);
//       outputChannel.show(true);
//     } catch (error) {
//       vscode.window.showErrorMessage(String(error));
//     }
//   });
//   const runSelectionCommand = vscode.commands.registerCommand('localCodeAssistant.runSelection', async () => {
//     const editor = vscode.window.activeTextEditor;
//     const selectedText = editor?.document.getText(editor.selection).trim() ?? '';
//     if (!selectedText) {
//       vscode.window.showWarningMessage('Select some code/text before running this command.');
//       return;
//     }
//     const instruction = await vscode.window.showInputBox({
//       prompt: 'Describe what you want done with the selected text (optional)',
//       placeHolder: 'e.g. Review this function',
//       ignoreFocusOut: true
//     });
//     const query = instruction ? `${instruction}\n\nContext:\n${selectedText}` : selectedText;
//     try {
//       const result = await vscode.window.withProgress(
//         {
//           location: vscode.ProgressLocation.Notification,
//           title: 'Local Code Assistant (Selection)',
//           cancellable: false
//         },
//         async () => runQuery(query, outputChannel)
//       );
//       if (!result) return;
//       chatViewProvider?.addResponse(result);
//       outputChannel.show(true);
//     } catch (error) {
//       vscode.window.showErrorMessage(String(error));
//     }
//   });
//   const openPanelCommand = vscode.commands.registerCommand('localCodeAssistant.openPanel', async () => {
//     if (!chatViewProvider) {
//       vscode.window.showInformationMessage('Sidebar not ready yet.');
//       return;
//     }
//     chatViewProvider.reveal();
//   });
//   context.subscriptions.push(runQueryCommand, runSelectionCommand, openPanelCommand, outputChannel);
// }
// export function deactivate() {}
// class ChatViewProvider implements vscode.WebviewViewProvider {
//   private view?: vscode.WebviewView;
//   constructor(private readonly extensionUri: vscode.Uri, private readonly submitHandler: (data: FormMessage) => void) {}
//   resolveWebviewView(webviewView: vscode.WebviewView) {
//     this.view = webviewView;
//     webviewView.webview.options = {
//       enableScripts: true,
//       localResourceRoots: [this.extensionUri]
//     };
//     webviewView.webview.html = this.getHtml(webviewView.webview);
//     this.postState();
//     webviewView.webview.onDidReceiveMessage(async (message) => {
//       console.log('[local-code-assistant][webviewMessage]', message.command);
//       if (message.command === 'runQuery') {
//         this.submitHandler(message.data as FormMessage);
//         return;
//       }
//       if (message.command === 'newChat') {
//         responseHistory.splice(0, responseHistory.length);
//         formState.prompt = '';
//         formState.contexts = [];
//         persistState();
//         this.refresh();
//         return;
//       }
//       if (message.command === 'copy') {
//         const entry = responseHistory[message.index];
//         if (!entry) return;
//         await vscode.env.clipboard.writeText(entry.response);
//         vscode.window.showInformationMessage('Response copied to clipboard.');
//       }
//       if (message.command === 'openFile') {
//         const entry = responseHistory[message.index];
//         if (!entry?.filePath) {
//           vscode.window.showErrorMessage('No file path found for this response.');
//           return;
//         }
//         const resolvedPath = path.isAbsolute(entry.filePath)
//           ? entry.filePath
//           : path.join(entry.cwd, entry.filePath);
//         if (!fs.existsSync(resolvedPath)) {
//           vscode.window.showErrorMessage(`File not found: ${resolvedPath}`);
//           return;
//         }
//         try {
//           const doc = await vscode.workspace.openTextDocument(resolvedPath);
//           await vscode.window.showTextDocument(doc);
//         } catch (error) {
//           vscode.window.showErrorMessage(`Failed to open file: ${error}`);
//         }
//       }
//     });
//   }
//   private async postState() {
//     if (!this.view) return;
//     const files = await this.getWorkspaceFiles();
//     console.log('[local-code-assistant][postState] sending hydrate', { includeHistory: formState.includeHistory, historyCount: responseHistory.length });
//     this.view.webview.postMessage({
//       command: 'hydrate',
//       formState,
//       suggestions: files
//     });
//   }
//   private async getWorkspaceFiles(): Promise<string[]> {
//     const folders = vscode.workspace.workspaceFolders;
//     if (!folders) return [];
//     try {
//       const uris = await vscode.workspace.findFiles(
//         '**/*',
//         '**/{.git,node_modules,.venv}/**',
//         60
//       );
//       const rel = uris.map((u) => vscode.workspace.asRelativePath(u, false));
//       const prefixed = rel.map((p) => `@${p}`);
//       // Limit total suggestions to keep the dropdown compact
//       return Array.from(new Set(prefixed)).slice(0, 30);
//     } catch (err) {
//       return [];
//     }
//   }
//   private getHtml(webview: vscode.Webview): string {
//     const config = getConfig();
//     const entries = responseHistory
//       .slice()
//       .reverse()
//       .map((entry, displayIndex) => {
//         const originalIndex = responseHistory.length - displayIndex - 1;
//         const escapedResponse = escapeHtml(entry.response);
//         const timestamp = new Date(entry.timestamp).toLocaleTimeString();
//         const openFileButton = entry.filePath
//           ? `<button data-index="${originalIndex}" class="open-file">Open ${escapeHtml(entry.filePath)}</button>`
//           : '';
//         const usage = entry.usage
//           ? `<div class="usage">Tokens - prompt: ${entry.usage.promptTokens ?? 'n/a'}, completion: ${entry.usage.completionTokens ?? 'n/a'}, total: ${entry.usage.totalTokens ?? 'n/a'}</div>`
//           : '';
//         const ctxArray = entry.contexts
//           ? entry.contexts
//           : (entry as any).context
//           ? [(entry as any).context]
//           : [];
//         const contextBlock = ctxArray.length
//           ? `<div><em>Contexts:</em> ${escapeHtml(ctxArray.join(', '))}</div>`
//           : '';
//         return `<section class="entry">
//           <header>
//             <strong>Response ${responseHistory.length - displayIndex}</strong>
//             <span>${timestamp}</span>
//           </header>
//           <div class="meta">Mode: ${escapeHtml(entry.mode)} | Backend: ${escapeHtml(entry.backend)} | Model: ${escapeHtml(entry.model)} | Temp: ${entry.temperature ?? 'n/a'}</div>
//           <div class="actions">
//             <button data-index="${originalIndex}" class="copy">Copy</button>
//             ${openFileButton}
//           </div>
//           <div class="bubble user"><strong>You:</strong> ${escapeHtml(entry.prompt)}${contextBlock}</div>
//           <div class="bubble assistant"><strong>Assistant:</strong> ${escapedResponse}</div>
//           ${usage}
//         </section>`;
//       })
//       .join('\n');
//     const cspSource = webview.cspSource;
//     const defaultBackend = formState.backend ?? config.backend ?? 'langgraph';
//     const backendOptions = ['langgraph', 'simple']
//       .map((value) => `<option value="${value}" ${value === defaultBackend ? 'selected' : ''}>${value}</option>`)
//       .join('');
//     const defaultModel = escapeHtml(formState.model || config.model || 'phi4-mini:3.8b');
//     const defaultTemp = typeof formState.temperature === 'number' ? formState.temperature : 0.1;
//     const defaultPrompt = escapeHtml(formState.prompt || '');
//     const defaultContext = escapeHtml((formState.contexts || []).join(', '));
//     const defaultMode = formState.mode || 'assistant';
//     const modeOptions = ['assistant', 'agent']
//       .map((value) => `<option value="${value}" ${value === defaultMode ? 'selected' : ''}>${value}</option>`)
//       .join('');
//     return `<!DOCTYPE html>
// <html lang="en">
// <head>
//   <meta charset="UTF-8">
//   <meta http-equiv="Content-Security-Policy"
//         content="default-src 'none'; img-src ${cspSource}; script-src 'unsafe-inline'; style-src ${cspSource} 'unsafe-inline';">
//   <style>
//     body { font-family: sans-serif; padding: 1rem; color: #eee; background: #1e1e1e; }
//     form { display: flex; flex-direction: column; gap: 0.5rem; margin-bottom: 1rem; }
//     textarea, select, input { width: 100%; padding: 0.4rem; border-radius: 4px; border: 1px solid #444; background: #2a2a2a; color: #eee; }
//     .dropdown { position: relative; }
//     .dropdown-list { position: absolute; top: 100%; left: 0; right: 0; max-height: 200px; overflow-y: auto; background: #1e1e1e; border: 1px solid #444; border-radius: 4px; z-index: 10; padding: 0.25rem; }
//     .dropdown-list.hidden { display: none; }
//     .dropdown-item { padding: 0.25rem 0.4rem; cursor: pointer; }
//     .dropdown-item:hover { background: #2a2a2a; }
//     label { font-size: 0.9rem; }
//     button { background: #007acc; color: #fff; border: none; padding: 0.6rem 1rem; border-radius: 4px; cursor: pointer; }
//     button:hover { background: #1a85ff; }
//     pre { white-space: pre-wrap; background: #111; color: #eee; padding: 1rem; border-radius: 4px; }
//     .entry { border-bottom: 1px solid #333; padding-bottom: 1rem; margin-bottom: 1rem; }
//     header { display: flex; justify-content: space-between; margin-bottom: 0.25rem; }
//     .actions { margin-bottom: 0.25rem; }
//     .meta { font-size: 0.85rem; color: #ccc; margin-bottom: 0.25rem; }
//     .usage { font-size: 0.85rem; color: #aaa; }
//     .toolbar { display: flex; gap: 0.5rem; margin-bottom: 0.25rem; }
//     .bubble { padding: 0.75rem; border-radius: 6px; margin-bottom: 0.4rem; }
//     .bubble.user { background: #0e639c; color: #fff; }
//     .bubble.assistant { background: #222; color: #eee; border: 1px solid #444; }
//     .toolbar { display: flex; gap: 0.5rem; margin-bottom: 0.25rem; }
//     .bubble { padding: 0.75rem; border-radius: 6px; margin-bottom: 0.4rem; }
//     .bubble.user { background: #0e639c; color: #fff; }
//     .bubble.assistant { background: #222; color: #eee; border: 1px solid #444; }
//     .controls-row { display: flex; gap: 0.5rem; align-items: center; }
//     .controls-row label { flex: 1; }
//     .temperature-display { font-variant-numeric: tabular-nums; margin-left: 0.5rem; }
//   </style>
// </head>
// <body>
//   <h2>Local Code Assistant</h2>
//   <form id="assistant-form">
//     <div class="toolbar">
//       <button type="button" id="new-chat">New Chat</button>
//       <label style="display:flex;align-items:center;gap:0.25rem;">
//         <input type="checkbox" id="include-history" />
//         <span style="font-size:0.85rem;">Include history in context</span>
//       </label>
//     </div>
//     <label>
//       Prompt
//       <textarea id="prompt" rows="3" placeholder="Ask the assistant...">${defaultPrompt}</textarea>
//     </label>
//     <label>
//       Context (optional, use @ to reference files/folders)
//       <div class="dropdown">
//         <input id="context" placeholder="Add system context or file summary..." value="${defaultContext}" />
//         <div id="context-dropdown" class="dropdown-list hidden"></div>
//       </div>
//     </label>
//     <div class="controls-row">
//       <label>Backend
//         <select id="backend">${backendOptions}</select>
//       </label>
//       <label>Model
//         <input id="model" value="${defaultModel}" />
//       </label>
//     </div>
//     <div class="controls-row">
//       <label>Mode
//         <select id="mode">${modeOptions}</select>
//       </label>
//     </div>
//     <div class="controls-row">
//       <label>Temperature
//         <input type="range" id="temperature" min="0" max="1" step="0.05" value="${defaultTemp}" />
//       </label>
//       <span class="temperature-display" id="temperature-label">${defaultTemp.toFixed(2)}</span>
//     </div>
//     <button type="submit">Run</button>
//   </form>
//   <section id="responses">
//     ${entries || '<p>No responses yet. Submit a prompt to begin.</p>'}
//   </section>
//   <script>
//     (function () {
//       const vscode = acquireVsCodeApi();
//       console.log('[local-code-assistant/webview] loaded');
//       const form = document.getElementById('assistant-form');
//       const promptEl = document.getElementById('prompt');
//       const contextEl = document.getElementById('context');
//       const dropdownEl = document.getElementById('context-dropdown');
//       const backendEl = document.getElementById('backend');
//       const modelEl = document.getElementById('model');
//       const modeEl = document.getElementById('mode');
//       const tempSlider = document.getElementById('temperature');
//       const tempLabel = document.getElementById('temperature-label');
//       var suggestionPool = [];
//       const newChatBtn = document.getElementById('new-chat');
//       const includeHistoryEl = document.getElementById('include-history');
//       const responsesEl = document.getElementById('responses');
//       function readFormState() {
//         const rawContext = contextEl && 'value' in contextEl ? contextEl.value : '';
//         const contexts = rawContext
//           .split(',')
//           .map((s) => s.trim())
//           .filter((s) => s.length > 0);
//         return {
//           prompt: promptEl && 'value' in promptEl ? promptEl.value : '',
//           contexts: contexts,
//           backend: backendEl && 'value' in backendEl ? backendEl.value : 'langgraph',
//           model: modelEl && 'value' in modelEl ? modelEl.value : '',
//       temperature: tempSlider && 'value' in tempSlider ? Number(tempSlider.value) : 0.1,
//       mode: modeEl && 'value' in modeEl ? modeEl.value : 'assistant',
//       includeHistory: includeHistoryEl && 'checked' in includeHistoryEl ? includeHistoryEl.checked : false
//     };
//   }
//       var state = (() => {
//         const saved = vscode.getState();
//         if (saved) {
//           return saved as any;
//         }
//         return { ...readFormState() };
//       })();
//       function applyStateToForm() {
//         console.log('[local-code-assistant/webview] applyStateToForm', state);
//         if (promptEl && 'value' in promptEl) promptEl.value = state.prompt || '';
//         const ctxs = Array.isArray(state.contexts)
//           ? state.contexts
//           : state.context
//           ? [state.context]
//           : [];
//         if (contextEl && 'value' in contextEl) contextEl.value = ctxs.join(', ');
//         if (backendEl && 'value' in backendEl) backendEl.value = state.backend || 'langgraph';
//         if (modelEl && 'value' in modelEl) modelEl.value = state.model || '';
//         if (modeEl && 'value' in modeEl) modeEl.value = state.mode || 'assistant';
//         if (tempSlider && 'value' in tempSlider) {
//           tempSlider.value = String(typeof state.temperature === 'number' ? state.temperature : 0.1);
//         }
//         if (tempLabel) {
//           var t = typeof state.temperature === 'number' ? state.temperature : 0.1;
//           tempLabel.textContent = t.toFixed(2);
//         }
//         if (includeHistoryEl && 'checked' in includeHistoryEl) includeHistoryEl.checked = !!(state as any).includeHistory;
//         renderHistoryVisibility();
//       }
//       function saveStateFromForm() {
//         const next = readFormState();
//         state = { ...state, ...next };
//         vscode.setState(state);
//         console.log('[local-code-assistant/webview] saveStateFromForm', state);
//         if (tempLabel) {
//           var t = typeof state.temperature === 'number' ? state.temperature : 0.1;
//           tempLabel.textContent = t.toFixed(2);
//         }
//       }
//       function renderHistoryVisibility() {
//         if (responsesEl) responsesEl.style.display = 'block';
//       }
//       function clearInputs() {
//         if (promptEl && 'value' in promptEl) promptEl.value = '';
//         if (contextEl && 'value' in contextEl) contextEl.value = '';
//         state.prompt = '';
//         state.contexts = [];
//         state.includeHistory = includeHistoryEl && 'checked' in includeHistoryEl ? includeHistoryEl.checked : false;
//         vscode.setState(state);
//       }
//       if (newChatBtn && 'addEventListener' in newChatBtn) {
//         newChatBtn.addEventListener('click', function () {
//           clearInputs();
//           vscode.postMessage({ command: 'newChat' });
//           renderHistoryVisibility();
//         });
//       }
//       function getFilterToken() {
//         const raw = contextEl && 'value' in contextEl ? contextEl.value : '';
//         const parts = raw.split(',');
//         return parts[parts.length - 1].trim();
//       }
//       function setContexts(list) {
//         if (!contextEl || !('value' in contextEl)) return;
//         contextEl.value = list.join(', ') + (list.length ? ', ' : '');
//         saveStateFromForm();
//       }
//       function renderSuggestions(filterText) {
//         if (!dropdownEl) return;
//         const filter = filterText ? filterText.toLowerCase() : '';
//         const matches = suggestionPool
//           .filter(function (s) { return !filter || s.toLowerCase().includes(filter); })
//           .slice(0, 30);
//         if (!matches.length || !filterText.startsWith('@')) {
//           dropdownEl.classList.add('hidden');
//           dropdownEl.innerHTML = '';
//           return;
//         }
//         dropdownEl.innerHTML = matches
//           .map(function (item) { return '<div class="dropdown-item" data-value="' + item + '">' + item + '</div>'; })
//           .join('');
//         dropdownEl.classList.remove('hidden');
//         dropdownEl.querySelectorAll('.dropdown-item').forEach(function (el) {
//           el.addEventListener('mousedown', function (evt) {
//             evt.preventDefault();
//             const value = el.getAttribute('data-value');
//             if (!value) return;
//             const current = readFormState().contexts;
//             if (!current.includes(value)) {
//               current.push(value);
//             }
//             setContexts(current);
//             dropdownEl.classList.add('hidden');
//           });
//         });
//       }
//       applyStateToForm();
//       if (tempSlider && tempLabel) {
//         tempSlider.addEventListener('input', function () {
//           tempLabel.textContent = Number(tempSlider.value).toFixed(2);
//           saveStateFromForm();
//         });
//       }
//       if (promptEl && 'addEventListener' in promptEl) {
//         promptEl.addEventListener('input', saveStateFromForm);
//       }
//       if (contextEl && 'addEventListener' in contextEl) {
//         contextEl.addEventListener('input', function () {
//           saveStateFromForm();
//           console.log('[local-code-assistant/webview] context input');
//           renderSuggestions(getFilterToken());
//         });
//         contextEl.addEventListener('focus', function () {
//           renderSuggestions(getFilterToken());
//         });
//         contextEl.addEventListener('blur', function () {
//           setTimeout(function () {
//             if (dropdownEl) dropdownEl.classList.add('hidden');
//           }, 150);
//         });
//       }
//       if (backendEl && 'addEventListener' in backendEl) {
//         backendEl.addEventListener('change', saveStateFromForm);
//       }
//       if (modelEl && 'addEventListener' in modelEl) {
//         modelEl.addEventListener('input', function () {
//           saveStateFromForm();
//           console.log('[local-code-assistant/webview] model input');
//         });
//       }
//       if (modeEl && 'addEventListener' in modeEl) {
//         modeEl.addEventListener('change', function () {
//           saveStateFromForm();
//           console.log('[local-code-assistant/webview] mode change');
//         });
//       }
//       if (includeHistoryEl && 'addEventListener' in includeHistoryEl) {
//         includeHistoryEl.addEventListener('change', function () {
//           saveStateFromForm();
//           console.log('[local-code-assistant/webview] includeHistory change');
//         });
//       }
//       if (form) {
//         form.addEventListener('submit', function (event) {
//           event.preventDefault();
//           saveStateFromForm();
//           const current = readFormState();
//           // Ensure history stays visible after submit
//           console.log('[local-code-assistant/webview] submit', current);
//           vscode.postMessage({
//             command: 'runQuery',
//           data: {
//             prompt: current.prompt,
//             contexts: current.contexts,
//             backend: current.backend,
//             model: current.model,
//             temperature: current.temperature,
//             mode: current.mode,
//             includeHistory: includeHistoryEl && 'checked' in includeHistoryEl ? includeHistoryEl.checked : false
//           }
//         });
//         // Do not clear inputs or hide history on submit; keep chat visible
//         });
//       }
//       window.addEventListener('message', function (event) {
//         const message = event.data;
//         if (!message) return;
//         if (message.command === 'hydrate' || message.command === 'suggestions') {
//           if (message.formState) {
//             state = { ...state, ...message.formState };
//             vscode.setState(state);
//             applyStateToForm();
//           }
//           if (Array.isArray(message.suggestions)) {
//             suggestionPool = message.suggestions;
//             console.log('[local-code-assistant/webview] hydrate/suggestions', suggestionPool.length);
//             renderSuggestions(getFilterToken());
//           }
//         }
//       });
//       document.querySelectorAll('.copy').forEach(function (button) {
//         button.addEventListener('click', function () {
//           const index = Number(button.getAttribute('data-index'));
//           vscode.postMessage({ command: 'copy', index: index });
//         });
//       });
//       document.querySelectorAll('.open-file').forEach(function (button) {
//         button.addEventListener('click', function () {
//           const index = Number(button.getAttribute('data-index'));
//           vscode.postMessage({ command: 'openFile', index: index });
//         });
//       });
//     })();
//   </script>
// </body>
// </html>`;
//   }
//   addResponse(result: QueryResult) {
//     result.filePath = extractFilePath(result.response);
//     responseHistory.push(result);
//     if (responseHistory.length > MAX_HISTORY) {
//       responseHistory.splice(0, responseHistory.length - MAX_HISTORY);
//     }
//     persistState();
//     this.refresh();
//   }
//   refresh() {
//     if (this.view) {
//       this.view.webview.html = this.getHtml(this.view.webview);
//       this.postState();
//     }
//   }
//   reveal() {
//     this.view?.show?.(true);
//   }
// }
/////////////////////////////////////////
const vscode = __importStar(require("vscode"));
const cp = __importStar(require("child_process"));
const path = __importStar(require("path"));
const fs = __importStar(require("fs"));
const responseHistory = [];
let chatViewProvider;
let formState = {
    prompt: '',
    contexts: [],
    backend: 'langgraph',
    model: 'phi4-mini:3.8b',
    temperature: 0.1,
    mode: 'assistant'
};
const MAX_HISTORY = 20;
const STORAGE_KEY = 'localCodeAssistant.state';
let extContext;
function getConfig() {
    var _a;
    const config = vscode.workspace.getConfiguration('localCodeAssistant');
    const pythonDefault = process.platform === 'win32' ? 'python' : 'python3';
    const resolvePython = (value) => {
        if (!value)
            return pythonDefault;
        // Expand patterns like ${env:VAR|fallback} anywhere in the string
        const expanded = value.replace(/\$\{env:([^|}]+)(\|([^}]+))?\}/g, (_m, envName, _fb, fallback) => {
            const envVal = process.env[envName];
            return envVal && envVal.trim().length ? envVal : (fallback || pythonDefault);
        });
        if (expanded.includes('${env:')) {
            // Fallback if something remained unresolved
            return pythonDefault;
        }
        return expanded || pythonDefault;
    };
    return {
        pythonPath: resolvePython((_a = config.get('pythonPath', pythonDefault)) !== null && _a !== void 0 ? _a : pythonDefault),
        cliPath: config.get('cliPath', 'scripts/cli/langgraph_agent.py'),
        backend: config.get('backend', 'langgraph'),
        model: config.get('model', 'phi4-mini:3.8b'),
        workingDirectory: config.get('workingDirectory', '')
    };
}
function persistState() {
    if (!extContext)
        return;
    const payload = { form: formState, history: responseHistory };
    extContext.globalState.update(STORAGE_KEY, payload);
}
function loadState() {
    if (!extContext)
        return;
    const data = extContext.globalState.get(STORAGE_KEY);
    if (data) {
        formState = { ...formState, ...data.form };
        responseHistory.splice(0, responseHistory.length, ...data.history.slice(-MAX_HISTORY));
    }
}
function escapeHtml(value) {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
function extractFilePath(response) {
    const match = response.match(/Successfully wrote to '([^']+)'/);
    return match ? match[1] : undefined;
}
async function buildAugmentedContext(baseContexts, prompt, workspaceUri) {
    const pieces = [];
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
        if (doc.isUntitled)
            continue;
        const rel = vscode.workspace.asRelativePath(doc.uri, false);
        const text = doc.getText().slice(0, 8000);
        pieces.push(`Open file: ${rel}\n${text}`);
    }
    // Resolve @ references in baseContext + prompt
    const combined = `${(baseContexts || []).join(' ')}\n${prompt}`;
    const tokens = Array.from(new Set((combined.match(/@[^\s]+/g) || []).map((t) => t.slice(1))));
    for (const token of tokens) {
        const target = vscode.Uri.joinPath(workspaceUri, token);
        try {
            const stat = await vscode.workspace.fs.stat(target);
            if (stat.type === vscode.FileType.File) {
                const data = await vscode.workspace.fs.readFile(target);
                const text = Buffer.from(data).toString('utf8').slice(0, 8000);
                pieces.push(`@${token}:\n${text}`);
            }
            else if (stat.type === vscode.FileType.Directory) {
                const files = await vscode.workspace.findFiles(`${token}/**/*`, `${token}/{.git,node_modules,.venv}/**`, 5);
                const rels = files.map((u) => vscode.workspace.asRelativePath(u, false));
                pieces.push(`@${token} (folder listing):\n${rels.join('\n')}`);
            }
        }
        catch (err) {
            // ignore missing
        }
    }
    return pieces.join('\n\n');
}
async function runQuery(query, output, overrides) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _j;
    const config = getConfig();
    const workspaceFolder = (_a = vscode.workspace.workspaceFolders) === null || _a === void 0 ? void 0 : _a[0];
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
    const mode = (_c = (_b = overrides === null || overrides === void 0 ? void 0 : overrides.mode) !== null && _b !== void 0 ? _b : formState.mode) !== null && _c !== void 0 ? _c : 'assistant';
    const backend = mode === 'agent' ? 'langgraph' : (_e = (_d = overrides === null || overrides === void 0 ? void 0 : overrides.backend) !== null && _d !== void 0 ? _d : formState.backend) !== null && _e !== void 0 ? _e : config.backend;
    const model = (_g = (_f = overrides === null || overrides === void 0 ? void 0 : overrides.model) !== null && _f !== void 0 ? _f : formState.model) !== null && _g !== void 0 ? _g : config.model;
    const temperature = (_h = overrides === null || overrides === void 0 ? void 0 : overrides.temperature) !== null && _h !== void 0 ? _h : formState.temperature;
    const baseContexts = (_j = overrides === null || overrides === void 0 ? void 0 : overrides.contexts) !== null && _j !== void 0 ? _j : formState.contexts;
    const augmentedContext = await buildAugmentedContext(baseContexts, query, workspaceFolder.uri);
    const args = [resolvedCliPath, '--backend', backend, '--model', model, '--json'];
    if (typeof temperature === 'number')
        args.push('--temperature', temperature.toString());
    if (augmentedContext && augmentedContext.trim())
        args.push('--context', augmentedContext);
    args.push(query);
    output.appendLine(`Running local agent (${backend}) with model '${model}'...`);
    output.appendLine(`Python: ${config.pythonPath}`);
    output.appendLine(`Resolved CLI: ${resolvedCliPath}`);
    output.appendLine(`CWD: ${cwd}`);
    output.appendLine(`Args: ${JSON.stringify(args)}`);
    output.appendLine(`Context bytes: ${Buffer.byteLength(augmentedContext || '', 'utf8')}, prompt len: ${query.length}`);
    return new Promise((resolve, reject) => {
        const start = Date.now();
        const timeoutMs = 60000;
        const child = cp.spawn(config.pythonPath, args, { cwd });
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
            output.appendLine(`[timeout] No response after ${timeoutMs / 1000}s, killing process.`);
            try {
                child.kill('SIGKILL');
            }
            catch (err) {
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
            var _a, _b, _c;
            clearTimeout(timer);
            output.appendLine(`[exit] code=${code} elapsed=${Date.now() - start}ms`);
            if (code !== 0) {
                const error = new Error(`Local agent exited with code ${code}`);
                if (stderr) {
                    output.appendLine(stderr);
                }
                return reject(error);
            }
            const jsonLine = (_a = stdout.trim().split('\n').filter(Boolean).pop()) !== null && _a !== void 0 ? _a : '';
            try {
                const payload = JSON.parse(jsonLine);
                const response = (_c = (_b = payload.response) !== null && _b !== void 0 ? _b : payload.error) !== null && _c !== void 0 ? _c : stdout.trim();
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
            }
            catch (error) {
                output.appendLine('Raw output:');
                output.appendLine(stdout);
                reject(new Error('Failed to parse agent output. Check the output channel for details.'));
            }
        });
    });
}
function activate(context) {
    extContext = context;
    loadState();
    const outputChannel = vscode.window.createOutputChannel('Local Code Assistant');
    outputChannel.appendLine('[local-code-assistant] Extension activated');
    const baseConfig = getConfig();
    formState.backend = formState.backend || baseConfig.backend;
    formState.model = formState.model || baseConfig.model;
    const handleSubmit = async (data) => {
        var _a, _b, _c, _d, _e, _f, _g;
        const prompt = (_a = data.prompt) === null || _a === void 0 ? void 0 : _a.trim();
        if (!prompt) {
            vscode.window.showWarningMessage('Please enter a prompt.');
            return;
        }
        formState = {
            prompt,
            contexts: (_c = (_b = data.contexts) !== null && _b !== void 0 ? _b : formState.contexts) !== null && _c !== void 0 ? _c : [],
            backend: (_d = data.backend) !== null && _d !== void 0 ? _d : baseConfig.backend,
            model: (_e = data.model) !== null && _e !== void 0 ? _e : baseConfig.model,
            temperature: typeof data.temperature === 'number' ? data.temperature : (_f = formState.temperature) !== null && _f !== void 0 ? _f : 0.1,
            mode: (_g = data.mode) !== null && _g !== void 0 ? _g : formState.mode
        };
        persistState();
        try {
            const result = await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: 'Local Code Assistant',
                cancellable: false
            }, async () => runQuery(prompt, outputChannel, {
                backend: data.backend,
                model: data.model,
                temperature: data.temperature,
                contexts: data.contexts,
                mode: data.mode
            }));
            if (!result)
                return;
            chatViewProvider === null || chatViewProvider === void 0 ? void 0 : chatViewProvider.addResponse(result);
            outputChannel.show(true);
        }
        catch (error) {
            vscode.window.showErrorMessage(String(error));
        }
    };
    chatViewProvider = new ChatViewProvider(context.extensionUri, handleSubmit);
    context.subscriptions.push(vscode.window.registerWebviewViewProvider('localCodeAssistant.history', chatViewProvider));
    const runQueryCommand = vscode.commands.registerCommand('localCodeAssistant.runQuery', async () => {
        const query = await vscode.window.showInputBox({
            prompt: 'Ask the local coding assistant',
            placeHolder: "e.g. Create a file called hello.py that prints 'Hello'",
            ignoreFocusOut: true
        });
        if (!query)
            return;
        try {
            const result = await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: 'Local Code Assistant',
                cancellable: false
            }, async () => runQuery(query, outputChannel));
            if (!result)
                return;
            chatViewProvider === null || chatViewProvider === void 0 ? void 0 : chatViewProvider.addResponse(result);
            outputChannel.show(true);
        }
        catch (error) {
            vscode.window.showErrorMessage(String(error));
        }
    });
    const runSelectionCommand = vscode.commands.registerCommand('localCodeAssistant.runSelection', async () => {
        var _a;
        const editor = vscode.window.activeTextEditor;
        const selectedText = (_a = editor === null || editor === void 0 ? void 0 : editor.document.getText(editor.selection).trim()) !== null && _a !== void 0 ? _a : '';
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
            const result = await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: 'Local Code Assistant (Selection)',
                cancellable: false
            }, async () => runQuery(query, outputChannel));
            if (!result)
                return;
            chatViewProvider === null || chatViewProvider === void 0 ? void 0 : chatViewProvider.addResponse(result);
            outputChannel.show(true);
        }
        catch (error) {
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
function deactivate() { }
class ChatViewProvider {
    constructor(extensionUri, submitHandler) {
        this.extensionUri = extensionUri;
        this.submitHandler = submitHandler;
    }
    resolveWebviewView(webviewView) {
        this.view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.extensionUri]
        };
        webviewView.webview.html = this.getHtml(webviewView.webview);
        this.postState();
        webviewView.webview.onDidReceiveMessage(async (message) => {
            if (message.command === 'runQuery') {
                this.submitHandler(message.data);
                return;
            }
            if (message.command === 'copy') {
                const entry = responseHistory[message.index];
                if (!entry)
                    return;
                await vscode.env.clipboard.writeText(entry.response);
                vscode.window.showInformationMessage('Response copied to clipboard.');
            }
            if (message.command === 'openFile') {
                const entry = responseHistory[message.index];
                if (!(entry === null || entry === void 0 ? void 0 : entry.filePath)) {
                    vscode.window.showErrorMessage('No file path found for this response.');
                    return;
                }
                const resolvedPath = path.isAbsolute(entry.filePath)
                    ? entry.filePath
                    : path.join(entry.cwd, entry.filePath);
                if (!fs.existsSync(resolvedPath)) {
                    vscode.window.showErrorMessage(`File not found: ${resolvedPath}`);
                    return;
                }
                try {
                    const doc = await vscode.workspace.openTextDocument(resolvedPath);
                    await vscode.window.showTextDocument(doc);
                }
                catch (error) {
                    vscode.window.showErrorMessage(`Failed to open file: ${error}`);
                }
            }
        });
    }
    async postState() {
        if (!this.view)
            return;
        const files = await this.getWorkspaceFiles();
        this.view.webview.postMessage({
            command: 'hydrate',
            formState,
            suggestions: files
        });
    }
    async getWorkspaceFiles() {
        const folders = vscode.workspace.workspaceFolders;
        if (!folders)
            return [];
        try {
            const uris = await vscode.workspace.findFiles('**/*', '**/{.git,node_modules,.venv}/**', 60);
            const rel = uris.map((u) => vscode.workspace.asRelativePath(u, false));
            const prefixed = rel.map((p) => `@${p}`);
            // Limit total suggestions to keep the dropdown compact
            return Array.from(new Set(prefixed)).slice(0, 30);
        }
        catch (err) {
            return [];
        }
    }
    getHtml(webview) {
        var _a, _b;
        const config = getConfig();
        const entries = responseHistory
            .slice()
            .reverse()
            .map((entry, displayIndex) => {
            var _a, _b, _c, _d;
            const originalIndex = responseHistory.length - displayIndex - 1;
            const escapedResponse = escapeHtml(entry.response);
            const timestamp = new Date(entry.timestamp).toLocaleTimeString();
            const openFileButton = entry.filePath
                ? `<button data-index="${originalIndex}" class="open-file">Open ${escapeHtml(entry.filePath)}</button>`
                : '';
            const usage = entry.usage
                ? `<div class="usage">Tokens - prompt: ${(_a = entry.usage.promptTokens) !== null && _a !== void 0 ? _a : 'n/a'}, completion: ${(_b = entry.usage.completionTokens) !== null && _b !== void 0 ? _b : 'n/a'}, total: ${(_c = entry.usage.totalTokens) !== null && _c !== void 0 ? _c : 'n/a'}</div>`
                : '';
            const ctxArray = entry.contexts
                ? entry.contexts
                : entry.context
                    ? [entry.context]
                    : [];
            const contextBlock = ctxArray.length
                ? `<div><em>Contexts:</em> ${escapeHtml(ctxArray.join(', '))}</div>`
                : '';
            return `<section class="entry">
          <header>
            <strong>Response ${responseHistory.length - displayIndex}</strong>
            <span>${timestamp}</span>
          </header>
          <div class="meta">Mode: ${escapeHtml(entry.mode)} | Backend: ${escapeHtml(entry.backend)} | Model: ${escapeHtml(entry.model)} | Temp: ${(_d = entry.temperature) !== null && _d !== void 0 ? _d : 'n/a'}</div>
          <div class="actions">
            <button data-index="${originalIndex}" class="copy">Copy</button>
            ${openFileButton}
          </div>
          <div class="bubble user"><strong>You:</strong> ${escapeHtml(entry.prompt)}${contextBlock}</div>
          <div class="bubble assistant"><strong>Assistant:</strong> ${escapedResponse}</div>
          ${usage}
        </section>`;
        })
            .join('\n');
        const cspSource = webview.cspSource;
        const defaultBackend = (_b = (_a = formState.backend) !== null && _a !== void 0 ? _a : config.backend) !== null && _b !== void 0 ? _b : 'langgraph';
        const backendOptions = ['langgraph', 'simple']
            .map((value) => `<option value="${value}" ${value === defaultBackend ? 'selected' : ''}>${value}</option>`)
            .join('');
        const defaultModel = escapeHtml(formState.model || config.model || 'phi4-mini:3.8b');
        const defaultTemp = typeof formState.temperature === 'number' ? formState.temperature : 0.1;
        const defaultPrompt = escapeHtml(formState.prompt || '');
        const defaultContext = escapeHtml((formState.contexts || []).join(', '));
        const defaultMode = formState.mode || 'assistant';
        const modeOptions = ['assistant', 'agent']
            .map((value) => `<option value="${value}" ${value === defaultMode ? 'selected' : ''}>${value}</option>`)
            .join('');
        return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; img-src ${cspSource}; script-src 'unsafe-inline'; style-src ${cspSource} 'unsafe-inline';">
  <style>
    body { font-family: sans-serif; padding: 1rem; color: #eee; background: #1e1e1e; }
    form { display: flex; flex-direction: column; gap: 0.5rem; margin-bottom: 1rem; }
    textarea, select, input { width: 100%; padding: 0.4rem; border-radius: 4px; border: 1px solid #444; background: #2a2a2a; color: #eee; }
    .dropdown { position: relative; }
    .dropdown-list { position: absolute; top: 100%; left: 0; right: 0; max-height: 200px; overflow-y: auto; background: #1e1e1e; border: 1px solid #444; border-radius: 4px; z-index: 10; padding: 0.25rem; }
    .dropdown-list.hidden { display: none; }
    .dropdown-item { padding: 0.25rem 0.4rem; cursor: pointer; }
    .dropdown-item:hover { background: #2a2a2a; }
    label { font-size: 0.9rem; }
    button { background: #007acc; color: #fff; border: none; padding: 0.6rem 1rem; border-radius: 4px; cursor: pointer; }
    button:hover { background: #1a85ff; }
    pre { white-space: pre-wrap; background: #111; color: #eee; padding: 1rem; border-radius: 4px; }
    .entry { border-bottom: 1px solid #333; padding-bottom: 1rem; margin-bottom: 1rem; }
    header { display: flex; justify-content: space-between; margin-bottom: 0.25rem; }
    .actions { margin-bottom: 0.25rem; }
    .meta { font-size: 0.85rem; color: #ccc; margin-bottom: 0.25rem; }
    .usage { font-size: 0.85rem; color: #aaa; }
    .toolbar { display: flex; gap: 0.5rem; margin-bottom: 0.25rem; }
    .bubble { padding: 0.75rem; border-radius: 6px; margin-bottom: 0.4rem; }
    .bubble.user { background: #0e639c; color: #fff; }
    .bubble.assistant { background: #222; color: #eee; border: 1px solid #444; }
    .controls-row { display: flex; gap: 0.5rem; align-items: center; }
    .controls-row label { flex: 1; }
    .temperature-display { font-variant-numeric: tabular-nums; margin-left: 0.5rem; }
  </style>
</head>
<body>
  <h2>Local Code Assistant</h2>
  <form id="assistant-form">
    <div class="toolbar">
      <button type="button" id="new-chat">New Chat</button>
    </div>
    <label>
      Prompt
      <textarea id="prompt" rows="3" placeholder="Ask the assistant...">${defaultPrompt}</textarea>
    </label>
    <label>
      Context (optional, use @ to reference files/folders)
      <div class="dropdown">
        <input id="context" placeholder="Add system context or file summary..." value="${defaultContext}" />
        <div id="context-dropdown" class="dropdown-list hidden"></div>
      </div>
    </label>
    <div class="controls-row">
      <label>Backend
        <select id="backend">${backendOptions}</select>
      </label>
      <label>Model
        <input id="model" value="${defaultModel}" />
      </label>
    </div>
    <div class="controls-row">
      <label>Mode
        <select id="mode">${modeOptions}</select>
      </label>
    </div>
    <div class="controls-row">
      <label>Temperature
        <input type="range" id="temperature" min="0" max="1" step="0.05" value="${defaultTemp}" />
      </label>
      <span class="temperature-display" id="temperature-label">${defaultTemp.toFixed(2)}</span>
    </div>
    <button type="submit">Run</button>
  </form>
  <section id="responses">
    ${entries || '<p>No responses yet. Submit a prompt to begin.</p>'}
  </section>
  <script>
    (function () {
      const vscode = acquireVsCodeApi();

      const form = document.getElementById('assistant-form');
      const promptEl = document.getElementById('prompt');
      const contextEl = document.getElementById('context');
      const dropdownEl = document.getElementById('context-dropdown');
      const backendEl = document.getElementById('backend');
      const modelEl = document.getElementById('model');
      const modeEl = document.getElementById('mode');
      const tempSlider = document.getElementById('temperature');
      const tempLabel = document.getElementById('temperature-label');
      var suggestionPool = [];
      const newChatBtn = document.getElementById('new-chat');

      function readFormState() {
        const rawContext = contextEl && 'value' in contextEl ? contextEl.value : '';
        const contexts = rawContext
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        return {
          prompt: promptEl && 'value' in promptEl ? promptEl.value : '',
          contexts: contexts,
          backend: backendEl && 'value' in backendEl ? backendEl.value : 'langgraph',
          model: modelEl && 'value' in modelEl ? modelEl.value : '',
          temperature: tempSlider && 'value' in tempSlider ? Number(tempSlider.value) : 0.1,
          mode: modeEl && 'value' in modeEl ? modeEl.value : 'assistant'
        };
      }

      var state = vscode.getState() || readFormState();

      function applyStateToForm() {
        if (promptEl && 'value' in promptEl) promptEl.value = state.prompt || '';
        const ctxs = Array.isArray(state.contexts)
          ? state.contexts
          : state.context
          ? [state.context]
          : [];
        if (contextEl && 'value' in contextEl) contextEl.value = ctxs.join(', ');
        if (backendEl && 'value' in backendEl) backendEl.value = state.backend || 'langgraph';
        if (modelEl && 'value' in modelEl) modelEl.value = state.model || '';
        if (modeEl && 'value' in modeEl) modeEl.value = state.mode || 'assistant';
        if (tempSlider && 'value' in tempSlider) {
          tempSlider.value = String(typeof state.temperature === 'number' ? state.temperature : 0.1);
        }
        if (tempLabel) {
          var t = typeof state.temperature === 'number' ? state.temperature : 0.1;
          tempLabel.textContent = t.toFixed(2);
        }
      }

      function saveStateFromForm() {
        state = readFormState();
        vscode.setState(state);
        if (tempLabel) {
          var t = typeof state.temperature === 'number' ? state.temperature : 0.1;
          tempLabel.textContent = t.toFixed(2);
        }
      }

      function clearInputs() {
        if (promptEl && 'value' in promptEl) promptEl.value = '';
        if (contextEl && 'value' in contextEl) contextEl.value = '';
        state.prompt = '';
        state.contexts = [];
        vscode.setState(state);
      }

      if (newChatBtn && 'addEventListener' in newChatBtn) {
        newChatBtn.addEventListener('click', function () {
          clearInputs();
        });
      }

      function getFilterToken() {
        const raw = contextEl && 'value' in contextEl ? contextEl.value : '';
        const parts = raw.split(',');
        return parts[parts.length - 1].trim();
      }

      function setContexts(list) {
        if (!contextEl || !('value' in contextEl)) return;
        contextEl.value = list.join(', ') + (list.length ? ', ' : '');
        saveStateFromForm();
      }

      function renderSuggestions(filterText) {
        if (!dropdownEl) return;
        const filter = filterText ? filterText.toLowerCase() : '';
        const matches = suggestionPool
          .filter(function (s) { return !filter || s.toLowerCase().includes(filter); })
          .slice(0, 30);
        if (!matches.length || !filterText.startsWith('@')) {
          dropdownEl.classList.add('hidden');
          dropdownEl.innerHTML = '';
          return;
        }
        dropdownEl.innerHTML = matches
          .map(function (item) { return '<div class="dropdown-item" data-value="' + item + '">' + item + '</div>'; })
          .join('');
        dropdownEl.classList.remove('hidden');
        dropdownEl.querySelectorAll('.dropdown-item').forEach(function (el) {
          el.addEventListener('mousedown', function (evt) {
            evt.preventDefault();
            const value = el.getAttribute('data-value');
            if (!value) return;
            const current = readFormState().contexts;
            if (!current.includes(value)) {
              current.push(value);
            }
            setContexts(current);
            dropdownEl.classList.add('hidden');
          });
        });
      }

      applyStateToForm();

      if (tempSlider && tempLabel) {
        tempSlider.addEventListener('input', function () {
          tempLabel.textContent = Number(tempSlider.value).toFixed(2);
          saveStateFromForm();
        });
      }

      if (promptEl && 'addEventListener' in promptEl) {
        promptEl.addEventListener('input', saveStateFromForm);
      }
      if (contextEl && 'addEventListener' in contextEl) {
        contextEl.addEventListener('input', function () {
          saveStateFromForm();
          renderSuggestions(getFilterToken());
        });
        contextEl.addEventListener('focus', function () {
          renderSuggestions(getFilterToken());
        });
        contextEl.addEventListener('blur', function () {
          setTimeout(function () {
            if (dropdownEl) dropdownEl.classList.add('hidden');
          }, 150);
        });
      }
      if (backendEl && 'addEventListener' in backendEl) {
        backendEl.addEventListener('change', saveStateFromForm);
      }
      if (modelEl && 'addEventListener' in modelEl) {
        modelEl.addEventListener('input', saveStateFromForm);
      }
      if (modeEl && 'addEventListener' in modeEl) {
        modeEl.addEventListener('change', saveStateFromForm);
      }

      if (form) {
        form.addEventListener('submit', function (event) {
          event.preventDefault();
          saveStateFromForm();

          const current = readFormState();
          vscode.postMessage({
            command: 'runQuery',
            data: {
              prompt: current.prompt,
              contexts: current.contexts,
              backend: current.backend,
              model: current.model,
              temperature: current.temperature,
              mode: current.mode
            }
          });
          clearInputs();
        });
      }

      window.addEventListener('message', function (event) {
        const message = event.data;
        if (!message) return;
        if (message.command === 'hydrate' || message.command === 'suggestions') {
          if (Array.isArray(message.suggestions)) {
            suggestionPool = message.suggestions;
            renderSuggestions(getFilterToken());
          }
        }
      });

      document.querySelectorAll('.copy').forEach(function (button) {
        button.addEventListener('click', function () {
          const index = Number(button.getAttribute('data-index'));
          vscode.postMessage({ command: 'copy', index: index });
        });
      });
      document.querySelectorAll('.open-file').forEach(function (button) {
        button.addEventListener('click', function () {
          const index = Number(button.getAttribute('data-index'));
          vscode.postMessage({ command: 'openFile', index: index });
        });
      });
    })();
  </script>
</body>
</html>`;
    }
    addResponse(result) {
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
        var _a, _b;
        (_b = (_a = this.view) === null || _a === void 0 ? void 0 : _a.show) === null || _b === void 0 ? void 0 : _b.call(_a, true);
    }
}
//# sourceMappingURL=extension.js.map