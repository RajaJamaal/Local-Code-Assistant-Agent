/**
 * Proposed changes kept across reloads (ADR-0023).
 *
 * Each change set is saved as one JSON file, `<set id>.json`, in a folder of
 * the workspace's storage (`ExtensionContext.storageUri`), which VS Code
 * keeps per workspace on this machine. The file holds the set's changes and
 * the answer that proposed them, so it does not depend on the history saved
 * in `workspaceState` reaching the disk. A set's file is written when the set
 * is proposed and again when one of its changes is applied or rejected. It is
 * deleted once nothing in it can be applied or undone, when its answer
 * leaves the history, or when the history is cleared. Without a workspace
 * there is no storage folder, and proposals live in memory only.
 *
 * A file read back is checked before anything in it is used: its shape, ids
 * that belong to its set, and a root that is one of the workspace's folders.
 * The paths are checked again when a change is applied (lib/paths.ts).
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { ChangeStore, parseSavedSet, SavedSet, SET_ID } from './lib/changes';
import { QueryResult } from './lib/types';

/** A saved set larger than this is not read: the agent writes at most 256 KiB a file. */
const MAX_SET_BYTES = 16 * 1024 * 1024;

export class ProposalFiles {
  /** File operations, one after another, so that a set's last write wins. */
  private queue: Promise<void> = Promise.resolve();

  /**
   * `folder` is undefined when the window has no workspace, and nothing is saved.
   * `entryOf` gives the history entry of a set, saved with it.
   */
  constructor(
    private readonly folder: vscode.Uri | undefined,
    private readonly store: ChangeStore,
    private readonly entryOf: (setId: string) => QueryResult | undefined,
    private readonly log: (line: string) => void
  ) {}

  /**
   * Restores the saved sets whose root is one of `roots`, and deletes the files that
   * are not such a set. Resolves to the sets restored, oldest first.
   */
  async restore(roots: readonly string[]): Promise<SavedSet[]> {
    if (!this.folder) return [];
    let files: [string, vscode.FileType][];
    try {
      files = await vscode.workspace.fs.readDirectory(this.folder);
    } catch {
      return []; // Nothing saved yet.
    }
    const allowed = new Set(roots.map((root) => path.resolve(root)));
    const restored: SavedSet[] = [];
    for (const [name, type] of files) {
      const setId = name.endsWith('.json') ? name.slice(0, -'.json'.length) : '';
      if (type !== vscode.FileType.File || !SET_ID.test(setId)) continue;
      const set = await this.read(name);
      if (set && set.setId === setId && allowed.has(path.resolve(set.root))) {
        this.store.restore(set);
        restored.push(set);
      } else {
        await this.remove(setId);
      }
    }
    return restored.sort((a, b) => (a.entry?.timestamp ?? 0) - (b.entry?.timestamp ?? 0));
  }

  /** Saves a set as it is now, or deletes its file when nothing in it is left to apply or undo. */
  save(setId: string): Promise<void> {
    return this.enqueue(async () => {
      const set = this.store.saved(setId);
      if (!this.folder) return;
      if (!set) {
        await this.delete(setId);
        return;
      }
      const entry = this.entryOf(setId);
      await vscode.workspace.fs.createDirectory(this.folder);
      await vscode.workspace.fs.writeFile(
        this.file(setId),
        Buffer.from(JSON.stringify(entry ? { ...set, entry } : set), 'utf8')
      );
    });
  }

  /** Deletes a set's file. */
  remove(setId: string): Promise<void> {
    return this.enqueue(() => this.delete(setId));
  }

  /** Resolves once every save and deletion asked for so far is done. */
  flush(): Promise<void> {
    return this.enqueue(async () => undefined);
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(work).catch((error: unknown) => {
      this.log(`[review] Could not save the proposed changes: ${error instanceof Error ? error.message : String(error)}`);
    });
    return this.queue;
  }

  private async delete(setId: string): Promise<void> {
    if (!this.folder) return;
    try {
      await vscode.workspace.fs.delete(this.file(setId));
    } catch {
      // Already gone.
    }
  }

  private async read(name: string): Promise<SavedSet | undefined> {
    if (!this.folder) return undefined;
    const uri = vscode.Uri.joinPath(this.folder, name);
    try {
      if ((await vscode.workspace.fs.stat(uri)).size > MAX_SET_BYTES) return undefined;
      return parseSavedSet(JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8')));
    } catch {
      return undefined;
    }
  }

  private file(setId: string): vscode.Uri {
    return vscode.Uri.joinPath(this.folder as vscode.Uri, `${setId}.json`);
  }
}
