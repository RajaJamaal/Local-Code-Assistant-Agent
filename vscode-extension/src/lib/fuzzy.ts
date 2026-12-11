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

/** A character code folded to lower case, without allocating for ASCII. */
function fold(code: number): number {
  if (code >= 65 && code <= 90) return code + 32;
  if (code < 128) return code;
  return String.fromCharCode(code).toLowerCase().charCodeAt(0);
}

function isUpperAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  if (code < 128) return code >= 65 && code <= 90;
  const ch = text[index];
  return ch !== ch.toLowerCase() && ch === ch.toUpperCase();
}

const SLASH = 47;
const BACKSLASH = 92;
/** `_`, `-`, `.` and space. */
const SEPARATOR_CODES = new Set([95, 45, 46, 32]);

/** The bonus for matching the character at `index`: word starts score more. */
function boundaryBonus(text: string, index: number): number {
  if (index === 0) return BONUS_BOUNDARY;
  const before = text.charCodeAt(index - 1);
  if (before === SLASH || before === BACKSLASH) return BONUS_AFTER_SLASH;
  if (SEPARATOR_CODES.has(before)) return BONUS_BOUNDARY;
  if (isUpperAt(text, index) && !isUpperAt(text, index - 1)) return BONUS_BOUNDARY - 1;
  return 0;
}

/**
 * Matches `query` (folded character codes) against `text[from, to)`, or
 * returns undefined. Finds the first place the whole query fits, then walks
 * back from its end to the latest start, so the matched characters sit as
 * close together as a single pass allows. Returns the score, and adds the
 * matched indices into `text` to `positions` if given.
 */
function matchRange(query: number[], text: string, from: number, to: number, positions?: number[]): number | undefined {
  let q = 0;
  let end = -1;
  for (let i = from; i < to; i++) {
    if (fold(text.charCodeAt(i)) === query[q] && ++q === query.length) {
      end = i;
      break;
    }
  }
  if (end < 0) return undefined;

  let start = end;
  q = query.length - 1;
  for (let i = end; i >= from; i--) {
    if (fold(text.charCodeAt(i)) === query[q]) {
      start = i;
      if (--q < 0) break;
    }
  }

  let score = 0;
  let previous = -1;
  q = 0;
  for (let i = start; i <= end && q < query.length; i++) {
    if (fold(text.charCodeAt(i)) !== query[q]) continue;
    let gain = SCORE_MATCH + boundaryBonus(text, i);
    if (previous >= 0) {
      const gap = i - previous - 1;
      if (gap === 0) gain += BONUS_CONSECUTIVE;
      else gain -= PENALTY_GAP_START + (gap - 1) * PENALTY_GAP_EXTENSION;
    } else if (i === from) {
      gain += BONUS_FIRST_CHAR;
    }
    score += gain;
    positions?.push(i);
    previous = i;
    q++;
  }
  return score;
}

/** True if the query's characters appear in `text` in order: one cheap pass. */
function isSubsequence(query: number[], text: string): boolean {
  let q = 0;
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 65 && code <= 90) code += 32;
    else if (code >= 128) code = fold(code);
    if (code === query[q] && ++q === query.length) return true;
  }
  return false;
}

/** The query as it is matched: lower case, without whitespace. */
export function normalizeQuery(query: string): string {
  return query.replace(/\s+/g, '').toLowerCase();
}

function codes(query: string): number[] {
  const q = normalizeQuery(query);
  const result: number[] = [];
  for (let i = 0; i < q.length; i++) result.push(fold(q.charCodeAt(i)));
  return result;
}

/** Where the file or folder name in `path` starts and ends, trailing slashes left out. */
function nameRange(path: string): [number, number] {
  let to = path.length;
  while (to > 0 && (path.charCodeAt(to - 1) === SLASH || path.charCodeAt(to - 1) === BACKSLASH)) to--;
  let from = to;
  while (from > 0 && path.charCodeAt(from - 1) !== SLASH && path.charCodeAt(from - 1) !== BACKSLASH) from--;
  return [from, to];
}

/** The score of `path`, or undefined; fills `positions` if given. */
function scoreCodes(query: number[], path: string, positions?: number[]): number | undefined {
  if (!query.length) return 0;
  if (!isSubsequence(query, path)) return undefined;
  const [from, to] = nameRange(path);
  const inName = matchRange(query, path, from, to, positions);
  if (inName !== undefined) return inName + BONUS_IN_NAME;
  return matchRange(query, path, 0, path.length, positions);
}

function withPositions(query: number[], path: string): FuzzyMatch | undefined {
  const positions: number[] = [];
  const score = scoreCodes(query, path, positions);
  return score === undefined ? undefined : { path, score, positions };
}

/**
 * Scores `path` against `query`, or returns undefined if it does not match.
 * The file or folder name is tried first; only if the query does not fit
 * there is the whole path used.
 */
export function fuzzyMatch(query: string, path: string): FuzzyMatch | undefined {
  return withPositions(codes(query), path);
}

function depth(path: string): number {
  let count = 1;
  for (let i = 0; i < path.length - 1; i++) {
    const code = path.charCodeAt(i);
    if (code === SLASH || code === BACKSLASH) count++;
  }
  return count;
}

interface Scored {
  path: string;
  score: number;
}

type Compare = (a: Scored, b: Scored) => number;

const byScore: Compare = (a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path);
const byDepth: Compare = (a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path);

/**
 * The best `limit` matches for `query` among `paths`: highest score first,
 * then shorter paths, then alphabetical. An empty query lists the
 * shallowest paths, so the dropdown starts with the top of the workspace.
 * Only the best `limit` are kept while searching, and only they get their
 * matched positions, so a big workspace is neither sorted nor marked in full.
 */
export function fuzzySearch(query: string, paths: Iterable<string>, limit = 30): FuzzyMatch[] {
  const q = codes(query);
  const compare = q.length ? byScore : byDepth;
  const best: Scored[] = [];
  if (limit <= 0) return [];
  for (const path of paths) {
    const score = scoreCodes(q, path);
    if (score === undefined) continue;
    const match = { path, score };
    if (best.length === limit && compare(match, best[limit - 1]) >= 0) continue;
    let at = best.length;
    while (at > 0 && compare(match, best[at - 1]) < 0) at--;
    best.splice(at, 0, match);
    if (best.length > limit) best.pop();
  }
  return best.map(({ path, score }) => ({ path, score, positions: withPositions(q, path)?.positions ?? [] }));
}
