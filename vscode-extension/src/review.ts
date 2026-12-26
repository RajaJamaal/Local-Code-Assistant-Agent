/**
 * Reviewing the agent's proposed changes in VS Code (ADR-0006).
 *
 * A proposed file is served from memory under the `lca-proposed` scheme and
 * shown in the diff editor next to the file as it is now. Apply goes
 * through a `WorkspaceEdit`, so Ctrl+Z undoes it and an open document keeps
 * its line endings, then saves the file. Nothing touches the workspace
 * before the user chooses Apply.
 */

import * as vscode from 'vscode';
import {
  CHANGE_ID,
  ChangeStore,
  changeIdOf,
  describeConflict,
  findConflict,
  PROPOSED_SCHEME,
  ProposedChange,
  proposedUriPath,
} from './lib/changes';
import { resolveTargetInsideRoot } from './lib/paths';

/** The problems a confirmation lists before "and n more". */
const MAX_PROBLEMS_SHOWN = 5;

export class ChangeReview implements vscode.TextDocumentContentProvider {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  /** Tells VS Code to read a proposal again: see {@link refresh}. */
  readonly onDidChange = this.changed.event;

  constructor(
    private readonly store: ChangeStore,
    private readonly log: (line: string) => void
  ) {}

  /** Registers the content provider and the commands. */
  register(context: vscode.ExtensionContext): void {
    context.subscriptions.push(
      this.changed,
      vscode.workspace.registerTextDocumentContentProvider(PROPOSED_SCHEME, this),
      vscode.commands.registerCommand('localCodeAssistant.reviewChange', (id: unknown) => this.review(asId(id))),
      vscode.commands.registerCommand('localCodeAssistant.applyChange', (target: unknown) =>
        this.apply(this.idFrom(target))
      ),
      vscode.commands.registerCommand('localCodeAssistant.rejectChange', (target: unknown) =>
        this.reject(this.idFrom(target))
      ),
      vscode.commands.registerCommand('localCodeAssistant.applyAllChanges', (setId: unknown) =>
        this.applyAll(typeof setId === 'string' ? setId : undefined)
      ),
      vscode.commands.registerCommand('localCodeAssistant.rejectAllChanges', (setId: unknown) =>
        this.rejectAll(typeof setId === 'string' ? setId : undefined)
      )
    );
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    if (uri.query === 'empty') return '';
    const id = changeIdOf(uri.path);
    return (id && this.store.get(id)?.content) ?? '';
  }

  /**
   * Has VS Code read these proposals again. After a reload, VS Code can restore a diff
   * editor before the extension has restored the proposal it shows (ADR-0023).
   */
  refresh(changes: readonly ProposedChange[]): void {
    for (const change of changes) this.changed.fire(this.proposedUri(change));
  }

  /** The proposal's URI: the right side of the diff. */
  proposedUri(change: ProposedChange): vscode.Uri {
    return vscode.Uri.from({ scheme: PROPOSED_SCHEME, path: proposedUriPath(change) });
  }

  /** Opens the diff editor: the file as it is now, and the proposal. */
  async review(id: string | undefined): Promise<void> {
    const change = id ? this.store.get(id) : undefined;
    if (!change) return;
    const right = this.proposedUri(change);
    const target = this.target(change);
    const exists = target !== undefined && (await currentText(target)) !== undefined;
    const left = exists ? target : right.with({ query: 'empty' });
    const label = change.original === undefined ? 'new file' : 'proposed';
    await vscode.commands.executeCommand('vscode.diff', left, right, `${change.path} (${label})`, { preview: true });
  }

  /** Applies one change after checking for conflicts. Resolves to whether it was applied. */
  async apply(id: string | undefined): Promise<boolean> {
    const change = id ? this.store.get(id) : undefined;
    if (!change || change.status !== 'pending') return false;
    const target = this.target(change);
    if (!target) {
      vscode.window.showErrorMessage(`Not applied: ${change.path} is outside the workspace or off limits.`);
      return false;
    }
    const current = await currentText(target);
    const conflict = findConflict(change, current);
    if (conflict) {
      const choice = await vscode.window.showWarningMessage(
        describeConflict(conflict, change.path),
        { modal: true },
        'Apply'
      );
      if (choice !== 'Apply') return false;
    }

    const edit = new vscode.WorkspaceEdit();
    if (current === undefined) {
      edit.createFile(target, { ignoreIfExists: true });
      edit.insert(target, new vscode.Position(0, 0), change.content);
    } else {
      const document = await vscode.workspace.openTextDocument(target);
      const whole = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
      edit.replace(target, whole, change.content);
    }
    if (!(await vscode.workspace.applyEdit(edit))) {
      vscode.window.showErrorMessage(`Could not apply the change to ${change.path}.`);
      return false;
    }
    // Save, so that the agent's next request reads what the user sees.
    await (await vscode.workspace.openTextDocument(target)).save();
    this.store.settle(change.id, 'applied');
    this.log(`[review] Applied ${change.path}`);
    await this.closeDiff(change);
    return true;
  }

  reject(id: string | undefined): void {
    const change = id ? this.store.get(id) : undefined;
    if (!change || !this.store.settle(change.id, 'rejected')) return;
    this.log(`[review] Rejected ${change.path}`);
    void this.closeDiff(change);
  }

  /**
   * Applies every pending change of one request, or of all requests. When the changes
   * leave problems in Python code (ADR-0014), it asks first, and says how many.
   */
  async applyAll(setId?: string): Promise<void> {
    const changes = this.pendingIn(setId);
    if (!changes.length) return;
    const problems = [...new Set(changes.map((c) => c.setId))].flatMap((id) => this.store.problemsOf(id));
    if (problems.length) {
      const anyway = changes.length > 1 ? 'Apply All Anyway' : 'Apply Anyway';
      const shown = problems.slice(0, MAX_PROBLEMS_SHOWN).join('\n');
      const more = problems.length > MAX_PROBLEMS_SHOWN ? `\nand ${problems.length - MAX_PROBLEMS_SHOWN} more` : '';
      const choice = await vscode.window.showWarningMessage(
        `${problems.length === 1 ? '1 problem remains' : `${problems.length} problems remain`} in the changed code.`,
        { modal: true, detail: shown + more },
        anyway
      );
      if (choice !== anyway) return;
    }
    let applied = 0;
    for (const change of changes) {
      if (await this.apply(change.id)) applied++;
    }
    if (changes.length > 1) {
      vscode.window.showInformationMessage(`Applied ${applied} of ${changes.length} changes.`);
    }
  }

  rejectAll(setId?: string): void {
    for (const change of this.pendingIn(setId)) this.reject(change.id);
  }

  /** Opens an applied change's file. */
  async open(id: string | undefined): Promise<void> {
    const change = id ? this.store.get(id) : undefined;
    const target = change && this.target(change);
    if (target) await vscode.window.showTextDocument(target);
  }

  private pendingIn(setId: string | undefined): ProposedChange[] {
    return setId ? this.store.inSet(setId).filter((c) => c.status === 'pending') : this.store.pending();
  }

  private target(change: ProposedChange): vscode.Uri | undefined {
    const real = resolveTargetInsideRoot(change.root, change.path);
    return real ? vscode.Uri.file(real) : undefined;
  }

  /** A change id from a command argument: an id, or the URI of the active diff editor. */
  private idFrom(target: unknown): string | undefined {
    if (target instanceof vscode.Uri) return target.scheme === PROPOSED_SCHEME ? changeIdOf(target.path) : undefined;
    if (typeof target === 'string') return asId(target);
    const active = vscode.window.activeTextEditor?.document.uri;
    return active?.scheme === PROPOSED_SCHEME ? changeIdOf(active.path) : undefined;
  }

  private async closeDiff(change: ProposedChange): Promise<void> {
    const right = this.proposedUri(change).toString();
    const tabs = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === right);
    if (tabs.length) await vscode.window.tabGroups.close(tabs);
  }
}

function asId(value: unknown): string | undefined {
  return typeof value === 'string' && CHANGE_ID.test(value) ? value : undefined;
}

/**
 * A file's text now, unsaved edits included, or undefined if there is no
 * such file. Only a dirty document has unsaved edits: VS Code keeps other
 * documents for a while after their editor closes, and their text can lag
 * behind the disk, so the disk is read instead.
 */
async function currentText(uri: vscode.Uri): Promise<string | undefined> {
  const open = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString());
  if (open?.isDirty) return open.getText();
  try {
    return Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
  } catch {
    return undefined;
  }
}
