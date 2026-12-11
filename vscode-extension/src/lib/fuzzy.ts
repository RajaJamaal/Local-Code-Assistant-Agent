/**
 * Fuzzy matching of workspace paths for `@` suggestions (audit BUG-7).
 *
 * A query matches a path when its characters appear in the path in order,
 * ignoring case: `extts` matches `src/extension.ts`. Matches are ranked by
 * where the characters fall: a match inside the file name beats one spread
 * over folders, and characters that start a word or follow the previous one
 * score more than scattered ones. The search is linear in the path's length,
 * so a whole workspace can be searched on every keystroke.
 */

/** A path that matches a query, with the indices of its matched characters. */
export interface FuzzyMatch {
  path: string;
  score: number;
  positions: number[];
}

const SCORE_MATCH = 16;
const BONUS_BOUNDARY = 8;
const BONUS_AFTER_SLASH = 10;
const BONUS_CONSECUTIVE = 6;
const BONUS_FIRST_CHAR = 4;
const BONUS_IN_NAME = 24;
const PENALTY_GAP_START = 3;
const PENALTY_GAP_EXTENSION = 1;

const SEPARATORS = new Set(['/', '\\', '_', '-', '.', ' ']);

function isUpper(ch: string): boolean {
  return ch !== ch.toLowerCase() && ch === ch.toUpperCase();
}

/** The bonus for matching the character at `index`: word starts score more. */
function boundaryBonus(text: string, index: number): number {
  if (index === 0) return BONUS_BOUNDARY;
  const before = text[index - 1];
  if (before === '/' || before === '\\') return BONUS_AFTER_SLASH;
  if (SEPARATORS.has(before)) return BONUS_BOUNDARY;
  if (isUpper(text[index]) && !isUpper(before)) return BONUS_BOUNDARY - 1;
  return 0;
}

/**
 * Matches `query` (already lower case, without spaces) against `text`, or
 * returns undefined. Finds the first place the whole query fits, then walks
 * back from its end to the latest start, so the matched characters sit as
 * close together as a single pass allows.
 */
function matchText(query: string, text: string): { score: number; positions: number[] } | undefined {
  const lower = text.toLowerCase();
  let q = 0;
  let end = -1;
  for (let i = 0; i < lower.length && q < query.length; i++) {
    if (lower[i] === query[q]) {
      q++;
      if (q === query.length) end = i;
    }
  }
  if (end < 0) return undefined;

  let start = end;
  q = query.length - 1;
  for (let i = end; i >= 0; i--) {
    if (lower[i] === query[q]) {
      start = i;
      if (--q < 0) break;
    }
  }

  const positions: number[] = [];
  let score = 0;
  let previous = -1;
  q = 0;
  for (let i = start; i <= end && q < query.length; i++) {
    if (lower[i] !== query[q]) continue;
    let gain = SCORE_MATCH + boundaryBonus(text, i);
    if (previous >= 0) {
      const gap = i - previous - 1;
      if (gap === 0) gain += BONUS_CONSECUTIVE;
      else gain -= PENALTY_GAP_START + (gap - 1) * PENALTY_GAP_EXTENSION;
    } else if (i === 0) {
      gain += BONUS_FIRST_CHAR;
    }
    score += gain;
    positions.push(i);
    previous = i;
    q++;
  }
  return { score, positions };
}

/** The query as it is matched: lower case, without whitespace. */
export function normalizeQuery(query: string): string {
  return query.replace(/\s+/g, '').toLowerCase();
}

/**
 * Scores `path` against `query`, or returns undefined if it does not match.
 * The file or folder name is tried first; only if the query does not fit
 * there is the whole path used.
 */
export function fuzzyMatch(query: string, path: string): FuzzyMatch | undefined {
  const q = normalizeQuery(query);
  if (!q) return { path, score: 0, positions: [] };
  const trimmed = path.replace(/[/\\]+$/, '');
  const nameStart = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1;
  const inName = matchText(q, trimmed.slice(nameStart));
  if (inName) {
    return {
      path,
      score: inName.score + BONUS_IN_NAME,
      positions: inName.positions.map((p) => p + nameStart),
    };
  }
  const inPath = matchText(q, path);
  return inPath ? { path, ...inPath } : undefined;
}

function depth(path: string): number {
  return path.replace(/[/\\]+$/, '').split(/[/\\]/).length;
}

/**
 * The best `limit` matches for `query` among `paths`: highest score first,
 * then shorter paths, then alphabetical. An empty query lists the
 * shallowest paths, so the dropdown starts with the top of the workspace.
 */
export function fuzzySearch(query: string, paths: Iterable<string>, limit = 30): FuzzyMatch[] {
  const q = normalizeQuery(query);
  const matches: FuzzyMatch[] = [];
  for (const path of paths) {
    const match = fuzzyMatch(q, path);
    if (match) matches.push(match);
  }
  if (!q) {
    matches.sort((a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path));
  } else {
    matches.sort(
      (a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path)
    );
  }
  return matches.slice(0, Math.max(0, limit));
}
