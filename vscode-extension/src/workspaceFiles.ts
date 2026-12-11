/**
 * The workspace's files for `@` suggestions, searched fuzzily (audit BUG-7).
 *
 * The file list is built on the first search, not at activation, and kept
 * current by a file system watcher, so typing never waits for `findFiles`
 * again. The index is dropped when workspace folders change.
 */

import * as vscode from 'vscode';
import { FuzzyMatch, fuzzySearch } from './lib/fuzzy';
import { EXCLUDE_GLOB, MAX_INDEXED_FILES, PathIndex } from './lib/pathIndex';

export class WorkspaceFiles implements vscode.Disposable {
  private index: Promise<PathIndex> | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor() {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*', false, true, false);
    this.disposables.push(
      watcher,
      watcher.onDidCreate((uri) => void this.created(uri)),
      watcher.onDidDelete((uri) => void this.deleted(uri)),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.index = undefined;
      })
    );
  }

  /** The best `limit` workspace files and folders for `query`. */
  async search(query: string, limit = 30): Promise<FuzzyMatch[]> {
    const index = await this.load();
    return fuzzySearch(query, index.paths(), limit);
  }

  dispose() {
    this.disposables.forEach((d) => d.dispose());
  }

  private load(): Promise<PathIndex> {
    if (!this.index) {
      this.index = this.build().catch(() => {
        this.index = undefined;
        return new PathIndex();
      });
    }
    return this.index;
  }

  private async build(): Promise<PathIndex> {
    if (!vscode.workspace.workspaceFolders?.length) return new PathIndex();
    const uris = await vscode.workspace.findFiles('**/*', EXCLUDE_GLOB, MAX_INDEXED_FILES);
    return new PathIndex(uris.map(relative));
  }

  /** Events only update an index that exists; they never start a build. */
  private async loaded(): Promise<PathIndex | undefined> {
    return this.index ? await this.index : undefined;
  }

  private async created(uri: vscode.Uri) {
    const index = await this.loaded();
    if (!index || !inWorkspace(uri)) return;
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.type & vscode.FileType.Directory) {
        // A folder moved or copied in may report only itself.
        const files = await vscode.workspace.findFiles(new vscode.RelativePattern(uri, '**/*'), EXCLUDE_GLOB, MAX_INDEXED_FILES);
        files.forEach((file) => index.add(relative(file)));
      } else {
        index.add(relative(uri));
      }
    } catch {
      // Gone again before it could be read.
    }
  }

  private async deleted(uri: vscode.Uri) {
    const index = await this.loaded();
    if (index && inWorkspace(uri)) index.remove(relative(uri));
  }
}

function relative(uri: vscode.Uri): string {
  return vscode.workspace.asRelativePath(uri, false);
}

function inWorkspace(uri: vscode.Uri): boolean {
  return uri.scheme === 'file' && vscode.workspace.getWorkspaceFolder(uri) !== undefined;
}
