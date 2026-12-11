/**
 * The workspace's files and folders, for `@` suggestions (audit BUG-7).
 *
 * Holds relative paths with `/` separators. Folders are derived from the
 * files beneath them and end with `/`, so `@src/` can be suggested. Paths
 * inside version control, editor and dependency folders are never held:
 * they could not be referenced anyway (see paths.ts).
 */

import { DENIED_PARTS } from './paths';

/** The most files indexed; a bigger workspace is searched within the first ones found. */
export const MAX_INDEXED_FILES = 50_000;

/** A glob for `findFiles` that skips the folders `@` references may not use. */
export const EXCLUDE_GLOB = `**/{${[...DENIED_PARTS].join(',')}}/**`;

function normalize(rel: string): string {
  return rel.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
}

/** True if `rel` is a relative path that may be suggested. */
export function isIndexable(rel: string): boolean {
  const path = normalize(rel);
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false;
  return path.split('/').every((part) => part !== '' && part !== '..' && !DENIED_PARTS.has(part));
}

/** The folders above `file`, each ending with `/`: `a/b/c.py` gives `a/` and `a/b/`. */
function foldersOf(file: string): string[] {
  const parts = file.split('/');
  const folders: string[] = [];
  for (let i = 1; i < parts.length; i++) folders.push(`${parts.slice(0, i).join('/')}/`);
  return folders;
}

/** A set of workspace files that also knows which folders contain them. */
export class PathIndex {
  private readonly files = new Set<string>();
  /** Each folder and how many indexed files lie beneath it. */
  private readonly folders = new Map<string, number>();

  constructor(files: Iterable<string> = [], private readonly maxFiles = MAX_INDEXED_FILES) {
    for (const file of files) this.add(file);
  }

  /** The number of files held. */
  get size(): number {
    return this.files.size;
  }

  /** Adds a file; ignored if it may not be suggested, is held already, or the index is full. */
  add(rel: string): boolean {
    const file = normalize(rel);
    if (!isIndexable(file) || this.files.has(file) || this.files.size >= this.maxFiles) return false;
    this.files.add(file);
    for (const folder of foldersOf(file)) this.folders.set(folder, (this.folders.get(folder) ?? 0) + 1);
    return true;
  }

  /** Removes a file, or a folder and every file beneath it. Returns how many files went. */
  remove(rel: string): number {
    const path = normalize(rel);
    if (!path) return 0;
    if (this.files.has(path)) {
      this.drop(path);
      return 1;
    }
    const prefix = `${path}/`;
    const beneath = [...this.files].filter((file) => file.startsWith(prefix));
    beneath.forEach((file) => this.drop(file));
    return beneath.length;
  }

  /** True if `rel` is an indexed file or a folder that contains one. */
  has(rel: string): boolean {
    const path = normalize(rel);
    return this.files.has(path) || this.folders.has(`${path}/`);
  }

  /** Every folder, then every file. */
  *paths(): IterableIterator<string> {
    yield* this.folders.keys();
    yield* this.files;
  }

  private drop(file: string) {
    this.files.delete(file);
    for (const folder of foldersOf(file)) {
      const count = (this.folders.get(folder) ?? 1) - 1;
      if (count > 0) this.folders.set(folder, count);
      else this.folders.delete(folder);
    }
  }
}
