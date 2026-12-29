/**
 * The context sent with a task (the extension side of audit PERF-1).
 *
 * Only what the user asks for is sent: the `@` files and folders on the
 * composer's chips or in the prompt, notes kept by older history entries, and
 * a selection the user added (ADR-0028). Whole open editors are not sent; the
 * agent reads more through its tools, and trims what it gets to its token
 * budget (docs/adr/0004).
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

/** A position as VS Code gives it: both counted from 0. */
export interface Position {
  line: number;
  character: number;
}

/**
 * The lines a selection covers, counted from 1. A selection that ends at the
 * start of a line, as one made by selecting whole lines does, does not cover
 * that line.
 */
export function selectedLines(start: Position, end: Position): { startLine: number; endLine: number } {
  const last = end.character === 0 && end.line > start.line ? end.line - 1 : end.line;
  return { startLine: start.line + 1, endLine: last + 1 };
}

/** How a selection's chip names it: `src/app.py#4-6`, or `src/app.py#4` for one line. */
export function selectionLabel(selection: Pick<Selection, 'path' | 'startLine' | 'endLine'>): string {
  const { path, startLine, endLine } = selection;
  return `${path}#${startLine}${endLine > startLine ? `-${endLine}` : ''}`;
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
