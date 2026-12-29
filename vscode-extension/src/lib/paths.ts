/**
 * Confine `@` references and opened files to the workspace (audit SEC-4).
 *
 * Mirrors the agent's sandbox (src/lca/sandbox.py): the real path, symlinks
 * included, must be inside the workspace's real path, and version control,
 * editor and dependency folders are off limits.
 */

import * as fs from 'fs';
import * as path from 'path';

export const DENIED_PARTS: ReadonlySet<string> = new Set([
  '.git',
  '.hg',
  '.svn',
  '.vscode',
  '.idea',
  '.venv',
  'node_modules',
]);

/**
 * The real path of an existing file or folder `ref` inside `root`, or
 * undefined if it does not exist, leaves the workspace, or is off limits.
 * `ref` may be relative to `root` or absolute.
 */
export function resolveInsideRoot(root: string, ref: string): string | undefined {
  if (!ref || ref.includes('\0')) return undefined;
  let realRoot: string;
  let real: string;
  try {
    realRoot = fs.realpathSync(root);
    real = fs.realpathSync(path.resolve(realRoot, ref));
  } catch {
    return undefined;
  }
  const rel = path.relative(realRoot, real);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
  if (rel.split(path.sep).some((part) => DENIED_PARTS.has(part))) return undefined;
  return real;
}

/**
 * Where a file the agent proposes, `ref` relative to `root`, would be
 * written: the real path of its nearest existing folder joined with the
 * rest. Undefined if `ref` is absolute, leaves the workspace, or is off
 * limits. The file itself may or may not exist.
 */
export function resolveTargetInsideRoot(root: string, ref: string): string | undefined {
  if (!ref || ref.includes('\0') || path.isAbsolute(ref)) return undefined;
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    return undefined;
  }
  // Walk up to the nearest folder that exists, then add back the missing names.
  let existing = path.resolve(realRoot, ref);
  const missing: string[] = []; // deepest first
  let real: string | undefined;
  while (real === undefined) {
    try {
      real = path.join(fs.realpathSync(existing), ...[...missing].reverse());
    } catch {
      missing.push(path.basename(existing));
      const parent = path.dirname(existing);
      if (parent === existing) return undefined;
      existing = parent;
    }
  }
  const rel = path.relative(realRoot, real);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
  if (rel.split(path.sep).some((part) => DENIED_PARTS.has(part))) return undefined;
  return real;
}

/** Whether `file` is `folder` or inside it. The paths are compared as given; links are not followed. */
export function isInsideFolder(folder: string, file: string): boolean {
  const rel = path.relative(folder, file);
  return !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}

/**
 * The `@` reference for a file or folder chosen in VS Code, such as in the
 * Explorer: its path relative to `root`, with forward slashes. Undefined for
 * the root itself, and for anything {@link resolveInsideRoot} refuses.
 */
export function workspaceReference(root: string, target: string): string | undefined {
  const real = resolveInsideRoot(root, target);
  if (!real) return undefined;
  const rel = path.relative(fs.realpathSync(root), real);
  return rel ? `@${rel.split(path.sep).join('/')}` : undefined;
}
