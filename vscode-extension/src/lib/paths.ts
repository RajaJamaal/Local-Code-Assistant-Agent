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
