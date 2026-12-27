/**
 * Changes the agent proposes, waiting for the user to apply or reject them
 * (ADR-0006).
 *
 * The store keeps each proposed file's content until the user decides. Each
 * request's changes form a set, which the extension also saves in the
 * workspace's storage, so that a reload does not lose them ({@link SavedSet},
 * ADR-0023). The diff editor shows a change through a URI in the
 * `lca-proposed` scheme. Before a change is applied, {@link findConflict}
 * compares the file as it is now with what the agent read, so the user's
 * own edits are not overwritten unseen.
 */

import { lineCounts } from './lineDiff';
import { FileChange } from './protocol';
import type { QueryResult } from './types';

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

/**
 * A change set as it is saved between sessions (ADR-0023): one JSON file per set
 * in the workspace's storage folder.
 */
export interface SavedSet {
  version: 1;
  setId: string;
  root: string;
  problems: string[];
  changes: Array<FileChange & { id: string; status: 'pending' | 'applied' | 'rejected' }>;
  /**
   * The answer that proposed the set, as the history keeps it. If the history has lost
   * it, for example because VS Code closed before saving its state, it is put back.
   */
  entry?: QueryResult;
}

/** A saved answer, if it looks like one and belongs to the set; the sidebar escapes every value. */
function parseSavedEntry(value: unknown, setId: string): QueryResult | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const entry = value as Record<string, unknown>;
  const valid =
    entry.changeSetId === setId &&
    typeof entry.prompt === 'string' &&
    typeof entry.response === 'string' &&
    typeof entry.cwd === 'string' &&
    typeof entry.model === 'string' &&
    typeof entry.timestamp === 'number' &&
    Number.isFinite(entry.timestamp) &&
    Array.isArray(entry.changes);
  return valid ? (entry as unknown as QueryResult) : undefined;
}

const SAVED_STATUSES: readonly string[] = ['pending', 'applied', 'rejected'];

/**
 * A saved set read back from disk, or undefined if it is not one: every field is
 * checked, and each change id must belong to the set.
 */
export function parseSavedSet(value: unknown): SavedSet | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const set = value as Record<string, unknown>;
  if (set.version !== 1 || typeof set.setId !== 'string' || !SET_ID.test(set.setId)) return undefined;
  if (typeof set.root !== 'string' || !set.root) return undefined;
  if (!Array.isArray(set.problems) || !set.problems.every((p) => typeof p === 'string')) return undefined;
  if (!Array.isArray(set.changes) || !set.changes.length) return undefined;
  const changes: SavedSet['changes'] = [];
  for (const raw of set.changes as unknown[]) {
    if (typeof raw !== 'object' || raw === null) return undefined;
    const change = raw as Record<string, unknown>;
    const { id, path, original, content, status } = change;
    if (typeof id !== 'string' || !CHANGE_ID.test(id) || !id.startsWith(`${set.setId}-`)) return undefined;
    if (typeof path !== 'string' || !path || typeof content !== 'string') return undefined;
    if (original !== undefined && typeof original !== 'string') return undefined;
    if (typeof status !== 'string' || !SAVED_STATUSES.includes(status)) return undefined;
    changes.push({ id, path, content, status: status as SavedSet['changes'][number]['status'], ...(original === undefined ? {} : { original }) });
  }
  if (new Set(changes.map((c) => c.id)).size !== changes.length) return undefined;
  const entry = parseSavedEntry(set.entry, set.setId);
  return {
    version: 1,
    setId: set.setId,
    root: set.root,
    problems: [...(set.problems as string[])],
    changes,
    ...(entry ? { entry } : {}),
  };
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

  /**
   * The set as it is saved, or undefined when there is nothing left to save: a set is
   * kept while one of its changes waits for review or can be undone.
   */
  saved(setId: string): SavedSet | undefined {
    const changes = this.inSet(setId);
    if (!changes.some((c) => c.status === 'pending' || c.status === 'applied')) return undefined;
    return {
      version: 1,
      setId,
      root: changes[0].root,
      problems: [...this.problemsOf(setId)],
      changes: changes.map((c) => ({
        id: c.id,
        path: c.path,
        ...(c.original === undefined ? {} : { original: c.original }),
        content: c.content,
        status: c.status === 'expired' ? 'rejected' : c.status,
      })),
    };
  }

  /** Puts back a set saved by an earlier session. A set already in the store is left as it is. */
  restore(set: SavedSet): ProposedChange[] {
    if (this.inSet(set.setId).length) return [];
    if (set.problems.length) this.problems.set(set.setId, [...set.problems]);
    return set.changes.map((saved) => {
      const change: ProposedChange = { ...saved, setId: set.setId, root: set.root };
      this.changes.set(change.id, change);
      return change;
    });
  }

  /** Forgets a set, for example when its answer leaves the history. */
  forget(setId: string): void {
    for (const change of this.inSet(setId)) this.changes.delete(change.id);
    this.problems.delete(setId);
  }

  /** The ids of the sets in the store. */
  setIds(): string[] {
    return [...new Set([...this.changes.values()].map((change) => change.setId))];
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

  /** Puts an applied change back to waiting for review, once Undo apply has restored its file. */
  reopen(id: string): boolean {
    const change = this.changes.get(id);
    if (!change || change.status !== 'applied') return false;
    change.status = 'pending';
    for (const listener of this.listeners) listener(change);
    return true;
  }

  /** Whether Undo apply can restore something in a set: one of its changes was applied in this store. */
  canUndo(setId: string): boolean {
    return this.inSet(setId).some((change) => change.status === 'applied');
  }

  /** Hears every change of status: applied, rejected, or back to pending after an undo. */
  onDidChangeStatus(listener: (change: ProposedChange) => void): void {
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

/**
 * Why undoing an applied change would overwrite something, or undefined if it would not.
 * `current` is the file's text now; the change's `content` is what Apply wrote.
 */
export function findUndoConflict(change: FileChange, current: string | undefined): Conflict | undefined {
  if (current === undefined) return change.original === undefined ? undefined : 'deleted';
  return sameText(current, change.content) ? undefined : 'changed';
}

/** What undoing over a conflict would do, to ask before it does. */
export function describeUndoConflict(conflict: Conflict, change: FileChange): string {
  if (conflict === 'deleted') {
    return `${change.path} has been deleted since the change was applied. Undoing creates it again as it was before.`;
  }
  return change.original === undefined
    ? `${change.path} has changed since the assistant created it. Undoing deletes it, with those changes.`
    : `${change.path} has changed since the change was applied. Undoing replaces those changes, including unsaved ones.`;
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

/**
 * The warning when VS Code did not save files that Apply or Undo apply changed in the
 * editor (ADR-0025). `done` says what happened, such as "The change is applied". The
 * agent reads files from disk, so its next request would not see what the editor shows.
 */
export function describeNotSaved(done: string, paths: readonly string[]): string {
  const one = paths.length === 1;
  const names = one ? paths[0] : `${paths.slice(0, -1).join(', ')} and ${paths[paths.length - 1]}`;
  return `${done}, but VS Code did not save ${names}. The agent reads files from disk, so save ${one ? 'it' : 'them'} before your next request.`;
}
