/**
 * Changes the agent proposes, waiting for the user to apply or reject them
 * (ADR-0006).
 *
 * The store keeps each proposed file's content in memory until the user
 * decides. The diff editor shows a change through a URI in the
 * `lca-proposed` scheme. Before a change is applied, {@link findConflict}
 * compares the file as it is now with what the agent read, so the user's
 * own edits are not overwritten unseen.
 */

import { lineCounts } from './lineDiff';
import { FileChange } from './protocol';

export const PROPOSED_SCHEME = 'lca-proposed';

export type ChangeStatus = 'pending' | 'applied' | 'rejected' | 'expired';

export interface ProposedChange extends FileChange {
  /** Unique in this window: identifies the change in URIs and messages. */
  id: string;
  /** The request that proposed it. */
  setId: string;
  /** The workspace folder the path is relative to. */
  root: string;
  status: ChangeStatus;
}

/** What the sidebar shows for a change, and what is kept in history. */
export interface ChangeSummary {
  id: string;
  path: string;
  isNew: boolean;
  status: ChangeStatus;
  /** The lines it adds and removes (UX-5); missing in history saved before 0.3. */
  added?: number;
  removed?: number;
}

export function summarize(change: ProposedChange): ChangeSummary {
  const { added, removed } = lineCounts(change.original, change.content);
  return { id: change.id, path: change.path, isNew: change.original === undefined, status: change.status, added, removed };
}

export class ChangeStore {
  private readonly changes = new Map<string, ProposedChange>();
  /** The problems each set's changes leave in Python code (ADR-0014), by set id. */
  private readonly problems = new Map<string, string[]>();
  private nextSet = 1;

  /**
   * `prefix` keeps ids unique across windows and reloads: history saved by
   * an earlier session names changes that no longer exist.
   */
  constructor(private readonly prefix = Date.now().toString(36)) {}
  private readonly listeners: Array<(change: ProposedChange) => void> = [];

  /** Adds the changes of one request and the problems they leave, and returns them, all pending. */
  add(root: string, changes: readonly FileChange[], problems: readonly string[] = []): ProposedChange[] {
    const setId = `${this.prefix}s${this.nextSet++}`;
    if (problems.length) this.problems.set(setId, [...problems]);
    return changes.map((change, index) => {
      const proposed: ProposedChange = {
        path: change.path,
        original: change.original,
        content: change.content,
        id: `${setId}-${index + 1}`,
        setId,
        root,
        status: 'pending',
      };
      this.changes.set(proposed.id, proposed);
      return proposed;
    });
  }

  get(id: string): ProposedChange | undefined {
    return this.changes.get(id);
  }

  /** The problems a set's changes leave in Python code; empty if none. */
  problemsOf(setId: string): readonly string[] {
    return this.problems.get(setId) ?? [];
  }

  /** The changes of one request, in the order proposed. */
  inSet(setId: string): ProposedChange[] {
    return [...this.changes.values()].filter((change) => change.setId === setId);
  }

  pending(): ProposedChange[] {
    return [...this.changes.values()].filter((change) => change.status === 'pending');
  }

  /** Records the user's decision. Only a pending change can change status. */
  settle(id: string, status: 'applied' | 'rejected'): boolean {
    const change = this.changes.get(id);
    if (!change || change.status !== 'pending') return false;
    change.status = status;
    for (const listener of this.listeners) listener(change);
    return true;
  }

  onDidSettle(listener: (change: ProposedChange) => void): void {
    this.listeners.push(listener);
  }
}

/**
 * The path of a change's URI: `/<id>/<file path>`, so the editor tab shows
 * the file's name and picks its language from the extension. The same URI
 * with the query `empty` is the empty left side of a new file's diff.
 */
export function proposedUriPath(change: Pick<ProposedChange, 'id' | 'path'>): string {
  return `/${change.id}/${change.path}`;
}

/** The change id in a `lca-proposed` URI's path, if it has one. */
export function changeIdOf(uriPath: string): string | undefined {
  const match = /^\/([a-z0-9]{1,40}-\d{1,5})\//.exec(uriPath);
  return match?.[1];
}

/** Ids as the store makes them: a set id, and a change id within it. */
export const SET_ID = /^[a-z0-9]{1,40}$/;
export const CHANGE_ID = /^[a-z0-9]{1,40}-\d{1,5}$/;

/** Line endings do not count as a difference: VS Code keeps a document's own. */
function sameText(a: string, b: string): boolean {
  return a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
}

export type Conflict =
  /** The file changed since the agent read it, perhaps with unsaved edits. */
  | 'changed'
  /** The agent created the file, but a file with that name exists now. */
  | 'exists'
  /** The agent changed the file, but it has been deleted since. */
  | 'deleted';

/**
 * Why applying `change` would overwrite something the agent did not see, or
 * undefined if it would not. `current` is the file's text now, unsaved edits
 * included, or undefined if there is no such file.
 */
export function findConflict(change: FileChange, current: string | undefined): Conflict | undefined {
  if (change.original === undefined) {
    if (current === undefined || sameText(current, change.content)) return undefined;
    return 'exists';
  }
  if (current === undefined) return 'deleted';
  return sameText(current, change.original) ? undefined : 'changed';
}

/** The question to ask before applying over a conflict. */
export function describeConflict(conflict: Conflict, path: string): string {
  switch (conflict) {
    case 'changed':
      return `${path} has changed since the assistant read it. Applying replaces those changes, including unsaved ones.`;
    case 'exists':
      return `The assistant created ${path}, but a file with that name exists now. Applying replaces it.`;
    case 'deleted':
      return `${path} has been deleted since the assistant read it. Applying creates it again.`;
  }
}
