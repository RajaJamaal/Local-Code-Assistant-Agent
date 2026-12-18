/**
 * How a run ended, and the next step the sidebar offers for it (UX-1, ADR-0016).
 *
 * The agent sends a failure code from protocol version 1 onwards (docs/protocol.md).
 * Older agents, and errors raised before the agent starts, have none, so the
 * error's text is matched as a fallback.
 */

export type Outcome = 'answered' | 'failed' | 'stopped';

export type FailureKind =
  | 'ollama_unreachable'
  | 'model_missing'
  | 'python_missing'
  | 'step_limit'
  | 'tool_errors'
  | 'stopped'
  | 'unknown';

/** What a button on an outcome card asks the extension to do. */
export const OUTCOME_ACTIONS = [
  'runAgain',
  'editPrompt',
  'checkOllama',
  'chooseModel',
  'openPythonSetting',
  'showOutput',
] as const;
export type OutcomeAction = (typeof OUTCOME_ACTIONS)[number];

const KNOWN_CODES: readonly string[] = ['ollama_unreachable', 'model_missing', 'step_limit', 'tool_errors', 'stopped'];

/** The kind of failure, from the agent's code or, without one, from the message. */
export function classifyFailure(error: string, code?: string): FailureKind {
  if (code && KNOWN_CODES.includes(code)) return code as FailureKind;
  if (/^Cannot reach Ollama/.test(error)) return 'ollama_unreachable';
  if (/^Ollama has no model named/.test(error)) return 'model_missing';
  if (/^Could not start |cannot run the agent because the lca package is not installed/.test(error)) {
    return 'python_missing';
  }
  if (/^Stopped after \d+ steps without a final answer/.test(error)) return 'step_limit';
  if (/^Stopped after \d+ failed actions/.test(error)) return 'tool_errors';
  if (error === 'Stopped by the user.') return 'stopped';
  return 'unknown';
}

export interface OutcomeButton {
  action: OutcomeAction;
  label: string;
}

const RUN_AGAIN: OutcomeButton = { action: 'runAgain', label: 'Run again' };
const EDIT_PROMPT: OutcomeButton = { action: 'editPrompt', label: 'Edit prompt' };

/** The buttons on a failed or stopped run's card, the most useful first. */
export function outcomeButtons(kind: FailureKind): OutcomeButton[] {
  switch (kind) {
    case 'ollama_unreachable':
      return [{ action: 'checkOllama', label: 'Check again' }, RUN_AGAIN];
    case 'model_missing':
      return [{ action: 'chooseModel', label: 'Choose a model' }, RUN_AGAIN];
    case 'python_missing':
      return [{ action: 'openPythonSetting', label: 'Open setting' }];
    case 'step_limit':
    case 'tool_errors':
    case 'stopped':
      return [RUN_AGAIN, EDIT_PROMPT];
    case 'unknown':
      return [{ action: 'showOutput', label: 'Show output' }, RUN_AGAIN];
  }
}

/** A short hint under the error, for failures where the request itself is the likely fix. */
export function outcomeHint(kind: FailureKind): string | undefined {
  return kind === 'step_limit' || kind === 'tool_errors'
    ? 'A narrower request, or an @ file in Context, often helps.'
    : undefined;
}

/** The card's heading. */
export function outcomeTitle(outcome: Outcome, steps: number): string {
  if (outcome === 'stopped') return `Stopped after ${steps} ${steps === 1 ? 'step' : 'steps'}`;
  return outcome === 'failed' ? 'Failed' : 'Answered';
}

/** What a screen reader hears when the run ends (UX-4). */
export function outcomeAnnouncement(outcome: Outcome, error: string | undefined, changes: number): string {
  if (outcome === 'stopped') return 'Stopped';
  if (outcome === 'failed') return `Failed: ${firstSentence(error ?? '')}`;
  if (!changes) return 'Answer ready';
  return `Answer ready: ${changes} ${changes === 1 ? 'change' : 'changes'} proposed`;
}

function firstSentence(text: string): string {
  const plain = text.replace(/`/g, '').trim();
  const end = plain.search(/\.(\s|$)/);
  return end > 0 ? plain.slice(0, end + 1) : plain;
}
