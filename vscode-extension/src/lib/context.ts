/**
 * The context sent with a task (the extension side of audit PERF-1).
 *
 * Only what the user asks for is sent: `@` files and folders, notes typed in
 * the Context field, and the current selection. Whole open editors are not
 * sent; the agent reads more through its tools, and trims what it gets to
 * its token budget (docs/adr/0004).
 */

/** Characters sent per file or selection; the agent's budget cuts further. */
export const MAX_CHARS_PER_ITEM = 8_000;

export interface ResolvedReference {
  /** The reference as written, without the `@`. */
  ref: string;
  kind: 'file' | 'folder' | 'missing';
  text?: string;
  entries?: string[];
}

export interface Selection {
  path: string;
  startLine: number;
  endLine: number;
  text: string;
}

/**
 * The `@` references in the Context entries and the prompt.
 *
 * A Context entry that starts with `@` is one reference as a whole, so a
 * file name with spaces works there; in the prompt a reference ends at the
 * first space or comma.
 */
export function referencesIn(contexts: readonly string[], prompt: string): string[] {
  const refs = contexts
    .map((c) => c.trim())
    .filter((c) => c.startsWith('@'))
    .map((c) => c.slice(1).trim());
  for (const match of prompt.matchAll(/(?:^|\s)@([^\s,]+)/g)) {
    refs.push(match[1]);
  }
  return [...new Set(refs.filter(Boolean))];
}

/** Context entries that are notes rather than references. */
export function notesIn(contexts: readonly string[]): string[] {
  return contexts.map((c) => c.trim()).filter((c) => c && !c.startsWith('@'));
}

function cap(text: string): string {
  return text.length > MAX_CHARS_PER_ITEM ? `${text.slice(0, MAX_CHARS_PER_ITEM)}\n[cut at ${MAX_CHARS_PER_ITEM} characters]` : text;
}

/** The context as the agent receives it on stdin. */
export function formatContext(parts: {
  notes: readonly string[];
  references: readonly ResolvedReference[];
  selection?: Selection;
}): string {
  const pieces: string[] = [];
  if (parts.notes.length) {
    pieces.push(`Notes from the user:\n${parts.notes.join('\n')}`);
  }
  if (parts.selection && parts.selection.text.trim()) {
    const { path, startLine, endLine, text } = parts.selection;
    pieces.push(`Selected in ${path} (lines ${startLine}-${endLine}):\n${cap(text)}`);
  }
  for (const ref of parts.references) {
    if (ref.kind === 'file') {
      pieces.push(`@${ref.ref}:\n${cap(ref.text ?? '')}`);
    } else if (ref.kind === 'folder') {
      pieces.push(`@${ref.ref} (folder):\n${(ref.entries ?? []).join('\n')}`);
    } else {
      pieces.push(`@${ref.ref}: not found in the workspace, or not allowed.`);
    }
  }
  return pieces.join('\n\n');
}
