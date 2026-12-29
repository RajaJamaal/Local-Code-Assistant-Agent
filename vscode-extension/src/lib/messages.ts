/**
 * Validation of messages from the webview (audit SEC-6).
 *
 * The webview is a browser page; a script injected into it could post
 * anything. Every message is checked against its expected shape before the
 * extension acts on it, and anything else is dropped.
 */

import { CHANGE_ID, SET_ID } from './changes';
import { OUTCOME_ACTIONS, OutcomeAction } from './outcome';
import { FormMessage, isMode, Mode } from './types';

export type WebviewMessage =
  | { command: 'runQuery'; data: FormMessage }
  | { command: 'stop' }
  | { command: 'reviewChange' | 'applyChange' | 'rejectChange' | 'openChange'; id: string }
  | { command: 'applyAll' | 'rejectAll' | 'undoApply'; setId: string }
  | { command: 'copy'; index: number }
  | { command: 'openFile'; index: number }
  | { command: 'outcomeAction'; action: OutcomeAction; index: number }
  | { command: 'searchFiles'; query: string; requestId: number }
  | { command: 'selectModel' }
  | { command: 'setMode'; mode: Mode }
  | { command: 'addSelection' | 'removeSelection' };

export const LIMITS = {
  promptChars: 32_000,
  contexts: 50,
  contextChars: 1_000,
  searchChars: 200,
} as const;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function optional<T>(value: unknown, check: (v: unknown) => v is T): value is T | undefined {
  return value === undefined || check(value);
}

function isOneOf<T extends string>(options: readonly T[]) {
  return (value: unknown): value is T => typeof value === 'string' && (options as readonly string[]).includes(value);
}

function isContexts(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= LIMITS.contexts &&
    value.every((c) => typeof c === 'string' && c.length <= LIMITS.contextChars)
  );
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

/**
 * The form: the prompt, the context entries, the mode, and whether the
 * selection's chip was shown. The selection's text is not the page's to send:
 * the extension keeps the copy the user added (ADR-0028). The model, tool
 * calling and the temperature are not the sidebar's to send either
 * (ADR-0027): a field it does not know is dropped.
 */
function parseForm(data: unknown): FormMessage | undefined {
  if (!isObject(data)) return undefined;
  const { prompt, contexts, mode, selection } = data;
  if (typeof prompt !== 'string' || prompt.length > LIMITS.promptChars) return undefined;
  if (!optional(contexts, isContexts) || !optional(mode, isMode) || !optional(selection, isBoolean)) return undefined;
  return { prompt, contexts, mode, selection };
}

/** Returns the message if it is well formed, otherwise undefined. */
export function parseWebviewMessage(raw: unknown): WebviewMessage | undefined {
  if (!isObject(raw)) return undefined;
  switch (raw.command) {
    case 'runQuery': {
      const data = parseForm(raw.data);
      return data ? { command: 'runQuery', data } : undefined;
    }
    case 'stop':
      return { command: 'stop' };
    case 'selectModel':
    case 'addSelection':
    case 'removeSelection':
      return { command: raw.command };
    case 'setMode':
      return isMode(raw.mode) ? { command: 'setMode', mode: raw.mode } : undefined;
    case 'reviewChange':
    case 'applyChange':
    case 'rejectChange':
    case 'openChange':
      return typeof raw.id === 'string' && CHANGE_ID.test(raw.id) ? { command: raw.command, id: raw.id } : undefined;
    case 'applyAll':
    case 'rejectAll':
    case 'undoApply':
      return typeof raw.setId === 'string' && SET_ID.test(raw.setId)
        ? { command: raw.command, setId: raw.setId }
        : undefined;
    case 'copy':
    case 'openFile':
      return isIndex(raw.index) ? { command: raw.command, index: raw.index } : undefined;
    case 'outcomeAction':
      return isOneOf(OUTCOME_ACTIONS)(raw.action) && isIndex(raw.index)
        ? { command: 'outcomeAction', action: raw.action, index: raw.index }
        : undefined;
    case 'searchFiles':
      return typeof raw.query === 'string' && raw.query.length <= LIMITS.searchChars && isIndex(raw.requestId)
        ? { command: 'searchFiles', query: raw.query, requestId: raw.requestId }
        : undefined;
    default:
      return undefined;
  }
}
