/**
 * How many lines a proposed change adds and removes, shown as `+n −m` on the
 * change card (UX-5).
 *
 * The counts are those of the shortest line diff, the one `git diff --stat`
 * shows, found with Myers' algorithm. A changed file is at most 256 KiB (the
 * agent's write limit), and the lines the two versions share at the start
 * and the end are skipped first, so a typical change costs little. A diff
 * longer than {@link MAX_EDITS} lines is not searched for: every line between
 * the shared start and end then counts as removed and added.
 */

export interface LineCounts {
  added: number;
  removed: number;
}

/** The longest diff searched for, in lines added and removed. */
export const MAX_EDITS = 2000;

/**
 * A text's lines, each with its line ending, so that a last line without one
 * differs from the same line with one, as in git. Windows line endings count
 * as Unix ones: VS Code keeps a document's own when it applies a change.
 */
export function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** The lines a change adds and removes; a new file (`original` undefined) only adds. */
export function lineCounts(original: string | undefined, content: string, maxEdits = MAX_EDITS): LineCounts {
  const after = splitLines(content);
  if (original === undefined) return { added: after.length, removed: 0 };
  const before = splitLines(original);

  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  const a = before.slice(start, endBefore);
  const b = after.slice(start, endAfter);
  if (!a.length || !b.length) return { added: b.length, removed: a.length };

  const edits = editCount(a, b, Math.min(maxEdits, a.length + b.length));
  if (edits === undefined) return { added: b.length, removed: a.length };
  // Each edit adds or removes one line, and the additions outnumber the removals by the change in length.
  return { added: (edits + b.length - a.length) / 2, removed: (edits - b.length + a.length) / 2 };
}

/**
 * The fewest lines to add and remove to turn `a` into `b`, or undefined if it
 * is more than `max`: the forward search of Myers' "An O(ND) Difference
 * Algorithm and Its Variations" (1986), keeping only the furthest point
 * reached on each diagonal.
 */
function editCount(a: readonly string[], b: readonly string[], max: number): number | undefined {
  const offset = max + 1;
  const furthest = new Int32Array(2 * max + 3);
  for (let edits = 0; edits <= max; edits++) {
    for (let diagonal = -edits; diagonal <= edits; diagonal += 2) {
      const down =
        diagonal === -edits ||
        (diagonal !== edits && furthest[offset + diagonal - 1] < furthest[offset + diagonal + 1]);
      let x = down ? furthest[offset + diagonal + 1] : furthest[offset + diagonal - 1] + 1;
      let y = x - diagonal;
      while (x < a.length && y < b.length && a[x] === b[y]) {
        x++;
        y++;
      }
      furthest[offset + diagonal] = x;
      if (x >= a.length && y >= b.length) return edits;
    }
  }
  return undefined;
}
