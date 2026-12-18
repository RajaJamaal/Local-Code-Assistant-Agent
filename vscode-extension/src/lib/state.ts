/**
 * Where the sidebar keeps its state between sessions (ADR-0015).
 *
 * The form's settings are shared by every window, so the chosen model follows the user.
 * The history belongs to one workspace, so one project's prompts and answers never show
 * in another's sidebar.
 */

import { FormState, QueryResult } from './types';

/** The part of `vscode.Memento` this module uses, so tests need no VS Code. */
export interface StateStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}

/** Shared by every window (`globalState`): the form's settings. */
export const FORM_KEY = 'localCodeAssistant.form';
/** Kept per workspace (`workspaceState`): the answers. */
export const HISTORY_KEY = 'localCodeAssistant.history';
/**
 * Before 0.2 the form and the history were stored together in `globalState`, so every
 * workspace showed the same history. Its form is still read once, when `FORM_KEY` is
 * missing. Its history is never shown, since nothing records which workspace each answer
 * came from, and it is left in place rather than deleted.
 */
export const LEGACY_KEY = 'localCodeAssistant.state';

interface LegacyState {
  form?: Partial<FormState>;
  history?: QueryResult[];
}

export interface LoadedState {
  /** The saved settings, without the prompt and the context entries. */
  form: Partial<FormState>;
  /** The workspace's answers, oldest first, at most `maxHistory`. */
  history: QueryResult[];
}

/**
 * Reads the saved settings and this workspace's history.
 *
 * Proposed content is held in memory only, so a change still pending when the window
 * closed comes back marked `expired`.
 */
export function loadState(global: StateStore, workspace: StateStore, maxHistory: number): LoadedState {
  const saved = global.get<Partial<FormState>>(FORM_KEY) ?? global.get<LegacyState>(LEGACY_KEY)?.form ?? {};
  const form: Partial<FormState> = { ...saved };
  delete form.prompt;
  delete form.contexts;

  const stored = workspace.get<QueryResult[]>(HISTORY_KEY);
  const history = (Array.isArray(stored) ? stored : []).slice(-maxHistory);
  for (const entry of history) {
    for (const change of entry.changes ?? []) {
      if (change.status === 'pending') change.status = 'expired';
    }
  }
  return { form, history };
}

/**
 * Saves the settings for every window and the history for this workspace only.
 *
 * The prompt and the context entries name the workspace's code, so they are not saved
 * with the shared settings.
 */
export async function saveState(
  global: StateStore,
  workspace: StateStore,
  form: FormState,
  history: QueryResult[]
): Promise<void> {
  const settings: Partial<FormState> = { ...form };
  delete settings.prompt;
  delete settings.contexts;
  await Promise.all([global.update(FORM_KEY, settings), workspace.update(HISTORY_KEY, history)]);
}
