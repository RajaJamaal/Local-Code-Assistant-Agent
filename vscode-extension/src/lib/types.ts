/** Shapes shared by the extension and its webview. */

export interface QueryResult {
  response: string;
  cwd: string;
  filePath?: string;
  timestamp: number;
  prompt: string;
  contexts?: string[];
  backend: string;
  model: string;
  temperature?: number;
  mode: string;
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
  backend?: Backend;
  model?: string;
  temperature?: number;
  mode?: Mode;
  showHistory?: boolean;
  tipsVisible?: boolean;
}

export interface FormState {
  prompt: string;
  contexts: string[];
  backend: string;
  model: string;
  temperature: number;
  mode: string;
  showHistory: boolean;
  tipsVisible: boolean;
}

export const BACKENDS = ['langgraph', 'simple'] as const;
export type Backend = (typeof BACKENDS)[number];

export const MODES = ['assistant', 'agent'] as const;
export type Mode = (typeof MODES)[number];
