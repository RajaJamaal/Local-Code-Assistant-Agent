/**
 * Reviewing the agent's proposed changes in VS Code (ADR-0006).
 *
 * A proposed file is served from memory under the `lca-proposed` scheme and
 * shown in the diff editor next to the file as it is now. Apply goes
 * through a `WorkspaceEdit`, so Ctrl+Z undoes it and an open document keeps
 * its line endings, then saves the file. Nothing touches the workspace
 * before the user chooses Apply. Undo apply restores a set's files as they
 * were before, in one `WorkspaceEdit`, and the changes wait for review again.
 * A file VS Code does not save stays changed in the editor, and a warning
 * says so (ADR-0025).
 */

import * as vscode from 'vscode';
import {
  CHANGE_ID,
  ChangeStore,
  changeIdOf,
  describeConflict,
  describeNotSaved,
  describeUndoConflict,
  findConflict,
  findUndoConflict,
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
      ),
      vscode.commands.registerCommand('localCodeAssistant.undoApply', (setId: unknown) =>
        this.undoApply(typeof setId === 'string' ? setId : undefined)
      ),
      vscode.commands.registerCommand('localCodeAssistant.nextChange', (target: unknown) =>
        this.next(this.idFrom(target))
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

  /**
   * Opens the diff of the next file in the same change set that waits for review, after
   * `id` and wrapping round, so a set can be reviewed without leaving the diff editor
   * (UX-5). Resolves to the change opened, if any.
   */
  async next(id: string | undefined): Promise<string | undefined> {
    const current = id ? this.store.get(id) : undefined;
    if (!current) return undefined;
    const set = this.store.inSet(current.setId);
    const start = set.findIndex((change) => change.id === current.id);
    const after = [...set.slice(start + 1), ...set.slice(0, start)];
    const next = after.find((change) => change.status === 'pending');
    if (!next) {
      vscode.window.showInformationMessage('No other file in this change set waits for review.');
      return undefined;
    }
    await this.review(next.id);
    return next.id;
  }

  /**
   * Applies one change after checking for conflicts. Resolves to whether it was applied.
   * A change VS Code did not save still counts as applied, with a warning (ADR-0025).
   */
  async apply(id: string | undefined): Promise<boolean> {
    const applied = await this.applyOne(id);
    if (applied && !applied.saved) {
      void vscode.window.showWarningMessage(describeNotSaved('The change is applied', [applied.change.path]));
    }
    return applied !== undefined;
  }

  /** Applies one change, without the warning about saving. Resolves to the change and whether VS Code saved it. */
  private async applyOne(id: string | undefined): Promise<{ change: ProposedChange; saved: boolean } | undefined> {
    const change = id ? this.store.get(id) : undefined;
    if (!change || change.status !== 'pending') return undefined;
    const target = this.target(change);
    if (!target) {
      vscode.window.showErrorMessage(`Not applied: ${change.path} is outside the workspace or off limits.`);
      return undefined;
    }
    const current = await currentText(target);
    const conflict = findConflict(change, current);
    if (conflict) {
      const choice = await vscode.window.showWarningMessage(
        describeConflict(conflict, change.path),
        { modal: true },
        'Apply'
      );
      if (choice !== 'Apply') return undefined;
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
      return undefined;
    }
    // Save, so that the agent's next request reads what the user sees. VS Code can refuse,
    // for example when the file changed on disk meanwhile, and then says why itself.
    const saved = await (await vscode.workspace.openTextDocument(target)).save();
    this.store.settle(change.id, 'applied');
    this.log(`[review] Applied ${change.path}${saved ? '' : ', but VS Code did not save it'}`);
    await this.closeDiff(change);
    return { change, saved };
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
    const unsaved: string[] = [];
    for (const change of changes) {
      const result = await this.applyOne(change.id);
      if (!result) continue;
      applied++;
      if (!result.saved) unsaved.push(result.change.path);
    }
    const done = changes.length > 1 ? `Applied ${applied} of ${changes.length} changes` : 'The change is applied';
    if (unsaved.length) {
      void vscode.window.showWarningMessage(describeNotSaved(done, unsaved));
    } else if (changes.length > 1) {
      vscode.window.showInformationMessage(`${done}.`);
    }
  }

  rejectAll(setId?: string): void {
    for (const change of this.pendingIn(setId)) this.reject(change.id);
  }

  /**
   * Restores the files of a set's applied changes as they were before Apply, in one
   * `WorkspaceEdit`, so that Ctrl+Z redoes them. A file that no longer holds what Apply
   * wrote is restored only if the user says so. The changes then wait for review again.
   * Resolves to the number of changes undone. A file VS Code did not save still counts as
   * restored, with a warning (ADR-0025).
   */
  async undoApply(setId: string | undefined): Promise<number> {
    const applied = setId ? this.store.inSet(setId).filter((c) => c.status === 'applied') : [];
    if (!applied.length) return 0;
    const plans: Array<{ change: ProposedChange; target: vscode.Uri; current: string | undefined }> = [];
    const conflicts: string[] = [];
    for (const change of applied) {
      const target = this.target(change);
      if (!target) {
        vscode.window.showErrorMessage(`Not undone: ${change.path} is outside the workspace or off limits.`);
        return 0;
      }
      const current = await currentText(target);
      const conflict = findUndoConflict(change, current);
      if (conflict) conflicts.push(describeUndoConflict(conflict, change));
      plans.push({ change, target, current });
    }
    if (conflicts.length) {
      const many = conflicts.length > 1;
      const choice = await vscode.window.showWarningMessage(
        many ? `${conflicts.length} files have changed since the changes were applied.` : conflicts[0],
        { modal: true, detail: many ? conflicts.join('\n') : undefined },
        'Undo Anyway'
      );
      if (choice !== 'Undo Anyway') return 0;
    }

    const edit = new vscode.WorkspaceEdit();
    const restored: Array<{ change: ProposedChange; target: vscode.Uri }> = [];
    for (const { change, target, current } of plans) {
      if (change.original === undefined) {
        if (current !== undefined) edit.deleteFile(target, { ignoreIfNotExists: true });
      } else if (current === undefined) {
        edit.createFile(target, { ignoreIfExists: true });
        edit.insert(target, new vscode.Position(0, 0), change.original);
        restored.push({ change, target });
      } else {
        const document = await vscode.workspace.openTextDocument(target);
        const whole = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
        edit.replace(target, whole, change.original);
        restored.push({ change, target });
      }
    }
    if (!(await vscode.workspace.applyEdit(edit))) {
      vscode.window.showErrorMessage('Could not undo the applied changes.');
      return 0;
    }
    const unsaved: string[] = [];
    for (const { change, target } of restored) {
      if (!(await (await vscode.workspace.openTextDocument(target)).save())) unsaved.push(change.path);
    }
    for (const { change } of plans) this.store.reopen(change.id);
    const notSaved = unsaved.length ? `; VS Code did not save ${unsaved.join(', ')}` : '';
    this.log(`[review] Undid ${plans.map((p) => p.change.path).join(', ')}${notSaved}`);
    if (unsaved.length) {
      const done = plans.length > 1 ? 'The changes are undone' : 'The change is undone';
      void vscode.window.showWarningMessage(describeNotSaved(done, unsaved));
    }
    return plans.length;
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

  /**
   * A change id from a command argument: an id, or a proposal's URI, as a button in the
   * diff editor's title passes it. Without one, the proposal in the active editor or tab.
   */
  private idFrom(target: unknown): string | undefined {
    if (target instanceof vscode.Uri) return target.scheme === PROPOSED_SCHEME ? changeIdOf(target.path) : undefined;
    if (typeof target === 'string') return asId(target);
    const active = vscode.window.activeTextEditor?.document.uri;
    if (active?.scheme === PROPOSED_SCHEME) return changeIdOf(active.path);
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    return tab instanceof vscode.TabInputTextDiff && tab.modified.scheme === PROPOSED_SCHEME
      ? changeIdOf(tab.modified.path)
      : undefined;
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
