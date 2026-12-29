/** Shapes shared by the extension and its webview. */

import { ChangeSummary } from './changes';
import { FailureKind, Outcome } from './outcome';
import { ModelTiming, TimelineStep } from './timeline';

/** One run in the history: answered, failed or stopped (ADR-0016). */
export interface QueryResult {
  /** The answer; empty for a run that failed or was stopped. */
  response: string;
  /** How the run ended; missing in history saved before 0.2, where every entry was answered. */
  outcome?: Outcome;
  /** For a failed run: the error, as Markdown, and its kind. */
  error?: string;
  failure?: FailureKind;
  /** The run's actions, and its model calls with their timings. */
  timeline?: TimelineStep[];
  timings?: ModelTiming[];
  cwd: string;
  filePath?: string;
  timestamp: number;
  prompt: string;
  contexts?: string[];
  /** The selection sent with the request, as its chip named it (`a.py#4-6`); its text is not kept (ADR-0028). */
  selection?: string;
  /** The tool-calling strategy; missing in history saved before 0.2. */
  strategy?: string;
  /** The request's mode; missing in history saved before 0.3, when every request was in Edit mode. */
  mode?: Mode;
  model: string;
  temperature?: number;
  steps?: number;
  elapsedSeconds?: number;
  /** Changes proposed for review (ADR-0006), and the request they belong to. */
  changes?: ChangeSummary[];
  changeSetId?: string;
  /** Problems the changes leave in Python code (ADR-0014), shown on the change card. */
  problems?: string[];
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

/**
 * What the webview's form submits. Tool calling and the temperature are
 * settings, not part of the form (ADR-0027).
 */
export interface FormMessage {
  prompt: string;
  contexts?: string[];
  mode?: Mode;
  /** Whether the composer showed the selection's chip, so the selection the user added goes too (ADR-0028). */
  selection?: boolean;
}

export interface FormState {
  prompt: string;
  contexts: string[];
  /** The model the sidebar's requests use: the one chosen with Choose Model, else the `localCodeAssistant.model` setting. */
  model: string;
  /** Kept per workspace, unlike the other settings (ADR-0024). */
  mode: Mode;
}

/** Form fields that versions before 0.3 saved, and that settings now replace (ADR-0027). */
export const RETIRED_FORM_FIELDS = ['strategy', 'temperature', 'tipsVisible'] as const;

/**
 * What the user lets a request do (ADR-0024). Ask only reads and answers: the agent is
 * offered no tool that changes anything. Edit, the default, may propose changes for review.
 */
export const MODES = ['ask', 'edit'] as const;
export type Mode = (typeof MODES)[number];

export function isMode(value: unknown): value is Mode {
  return value === 'ask' || value === 'edit';
}

/** Which key sends the composer's prompt: Enter, or Ctrl+Enter (Cmd+Enter on macOS) (ADR-0028). */
export const SEND_KEYS = ['enter', 'ctrlEnter'] as const;
export type SendWith = (typeof SEND_KEYS)[number];

export function isSendWith(value: unknown): value is SendWith {
  return value === 'enter' || value === 'ctrlEnter';
}

/** How the model calls tools: `lca run --strategy` (see docs/adr/0002). */
export const STRATEGIES = ['constrained', 'native'] as const;
export type Strategy = (typeof STRATEGIES)[number];
