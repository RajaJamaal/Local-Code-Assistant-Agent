/**
 * The status bar item: is Ollama running, and is the chosen model installed
 * and loaded. Clicking it opens the model picker.
 *
 * It checks when the extension starts, every 30 seconds while the window
 * has focus, when the window regains focus, and after each request.
 */

import * as vscode from 'vscode';
import { checkOllama, describeStatus, FetchJson, OllamaStatus } from './lib/ollama';

const REFRESH_MS = 30_000;

/** GET a URL with Node's fetch and parse its JSON. */
const fetchJson: FetchJson = async (url, signal) => {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
};

export class OllamaStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly changed = new vscode.EventEmitter<OllamaStatus>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly timer: NodeJS.Timeout;
  private status: OllamaStatus | undefined;
  private checking: Promise<OllamaStatus> | undefined;
  private busy = false;

  /** Fires after each check. */
  readonly onDidChange = this.changed.event;

  /**
   * @param model The model the next request will use.
   * @param url The Ollama server, or undefined if the setting is not a usable URL.
   */
  constructor(
    private readonly model: () => string,
    private readonly url: () => string | undefined
  ) {
    this.item = vscode.window.createStatusBarItem('localCodeAssistant.ollama', vscode.StatusBarAlignment.Right, 100);
    this.item.name = 'Local Code Assistant: Ollama';
    this.item.command = 'localCodeAssistant.selectModel';
    this.render();
    this.item.show();
    this.timer = setInterval(() => {
      if (vscode.window.state.focused && !this.busy) void this.refresh();
    }, REFRESH_MS);
    this.disposables.push(
      this.item,
      this.changed,
      vscode.window.onDidChangeWindowState((state) => {
        if (state.focused) void this.refresh();
      })
    );
    void this.refresh();
  }

  /** The last status, or a fresh one if none has been read yet. */
  current(): Promise<OllamaStatus> {
    return this.status ? Promise.resolve(this.status) : this.refresh();
  }

  /** Checks Ollama now; concurrent calls share one check. */
  refresh(): Promise<OllamaStatus> {
    if (!this.checking) {
      const url = this.url();
      const check: Promise<OllamaStatus> = url
        ? checkOllama(url, fetchJson)
        : Promise.resolve({
            state: 'offline',
            url: String(vscode.workspace.getConfiguration('localCodeAssistant').get('ollamaUrl')),
            error: 'the localCodeAssistant.ollamaUrl setting is not an http or https URL',
          });
      this.checking = check.then((status) => {
        this.status = status;
        this.checking = undefined;
        this.render();
        this.changed.fire(status);
        return status;
      });
    }
    return this.checking;
  }

  /** Shows that a request is running; checks again when it ends, as the model may have loaded. */
  setBusy(busy: boolean) {
    this.busy = busy;
    this.render();
    if (!busy) void this.refresh();
  }

  /** Redraws the item, for example after the model changed. */
  render() {
    const view = describeStatus(this.status, this.model(), this.busy);
    this.item.text = view.text;
    this.item.tooltip = view.tooltip;
    this.item.backgroundColor = view.warning ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
  }

  dispose() {
    clearInterval(this.timer);
    this.disposables.forEach((d) => d.dispose());
  }
}
