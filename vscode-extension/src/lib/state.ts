/**
 * Where the sidebar keeps its state between sessions (ADR-0015).
 *
 * The form's settings are shared by every window, so the chosen model follows the user.
 * The history belongs to one workspace, so one project's prompts and answers never show
 * in another's sidebar. So does the mode (ADR-0024): Ask chosen for one project does not
 * stop another from proposing changes.
 */

import { ChangeStatus } from './changes';
import { FormState, isMode, QueryResult } from './types';

/** The part of `vscode.Memento` this module uses, so tests need no VS Code. */
export interface StateStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}

/** Shared by every window (`globalState`): the form's settings. */
export const FORM_KEY = 'localCodeAssistant.form';
/** Kept per workspace (`workspaceState`): the answers. */
export const HISTORY_KEY = 'localCodeAssistant.history';
/** Kept per workspace (`workspaceState`): Ask or Edit mode. */
export const MODE_KEY = 'localCodeAssistant.mode';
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
  /** The saved settings, without the prompt and the context entries; the mode is this workspace's. */
  form: Partial<FormState>;
  /** The workspace's answers, oldest first, at most `maxHistory`. */
  history: QueryResult[];
}

/**
 * Reads the saved settings and this workspace's history. The changes' statuses are as
 * saved: {@link reconcileChanges} brings them in line with the proposals restored from
 * the workspace's storage.
 */
export function loadState(global: StateStore, workspace: StateStore, maxHistory: number): LoadedState {
  const saved = global.get<Partial<FormState>>(FORM_KEY) ?? global.get<LegacyState>(LEGACY_KEY)?.form ?? {};
  const form: Partial<FormState> = { ...saved };
  delete form.prompt;
  delete form.contexts;
  delete form.mode;
  const mode = workspace.get<unknown>(MODE_KEY);
  if (isMode(mode)) form.mode = mode;

  const stored = workspace.get<QueryResult[]>(HISTORY_KEY);
  const history = (Array.isArray(stored) ? stored : []).slice(-maxHistory);
  return { form, history };
}

/**
 * Brings the history's changes in line with the proposals restored from storage
 * (ADR-0023): a change the store has takes its status from it. A change marked pending
 * that the store does not have comes back `expired`: its set was saved by a version
 * before 0.3, or could not be read. Returns whether any status changed.
 */
export function reconcileChanges(
  history: readonly QueryResult[],
  statusOf: (id: string) => ChangeStatus | undefined
): boolean {
  let changed = false;
  for (const entry of history) {
    for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
      const status = statusOf(change.id) ?? (change.status === 'pending' ? 'expired' : change.status);
      if (status !== change.status) {
        change.status = status;
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Saves the settings for every window, and the history and the mode for this workspace only.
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
  delete settings.mode;
  await Promise.all([
    global.update(FORM_KEY, settings),
    workspace.update(HISTORY_KEY, history),
    workspace.update(MODE_KEY, form.mode),
  ]);
}
