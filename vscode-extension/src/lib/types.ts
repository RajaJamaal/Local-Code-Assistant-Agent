/** Shapes shared by the extension and its webview. */

import { ChangeSummary } from './changes';

export interface QueryResult {
  response: string;
  cwd: string;
  filePath?: string;
  timestamp: number;
  prompt: string;
  contexts?: string[];
  /** The tool-calling strategy; missing in history saved before 0.2. */
  strategy?: string;
  model: string;
  temperature?: number;
  steps?: number;
  elapsedSeconds?: number;
  /** Changes proposed for review (ADR-0006), and the request they belong to. */
  changes?: ChangeSummary[];
  changeSetId?: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

/** What the webview's form submits. */
export interface FormMessage {
  prompt: string;
  contexts?: string[];
  strategy?: Strategy;
  model?: string;
  temperature?: number;
  showHistory?: boolean;
  tipsVisible?: boolean;
}

export interface FormState {
  prompt: string;
  contexts: string[];
  strategy: string;
  model: string;
  temperature: number;
  showHistory: boolean;
  tipsVisible: boolean;
}

/** How the model calls tools: `lca run --strategy` (see docs/adr/0002). */
export const STRATEGIES = ['constrained', 'native'] as const;
export type Strategy = (typeof STRATEGIES)[number];
