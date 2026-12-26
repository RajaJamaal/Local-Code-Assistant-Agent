/**
 * Messages between the extension and `lca serve --stdio` (ADR-0005).
 *
 * JSON-RPC 2.0, one JSON object per line. `src/lca/protocol.py` is the
 * definition and `docs/protocol.md` the reference. This module mirrors them:
 * a TypeScript type and a runtime shape for each message. The contract test
 * (`test/protocol.test.ts`) checks every example in `protocol/examples.json`
 * against these shapes, as the Python tests do against the pydantic models.
 */

export const PROTOCOL_VERSION = 1;

export type RequestId = number | string;

/** JSON-RPC error codes; the last two are this protocol's own. */
export const ErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  NotInitialized: -32002,
  Busy: -32001,
} as const;

export type Strategy = 'constrained' | 'native';

export interface InitializeParams {
  workspace: string;
  model?: string;
  strategy?: Strategy;
  temperature?: number;
  allowCommands?: boolean;
  ollamaUrl?: string;
  warmUp?: boolean;
  /** Return changes for review instead of writing them (ADR-0006). The server's default is true. */
  reviewChanges?: boolean;
}

export interface InitializeResult {
  protocolVersion: number;
  serverVersion: string;
  workspace: string;
  tools: string[];
}

/** What the user lets a chat do (ADR-0024): `ask` only reads and answers; `edit` may propose changes. */
export type Mode = 'ask' | 'edit';

export interface ChatParams {
  prompt: string;
  context?: string;
  model?: string;
  strategy?: Strategy;
  temperature?: number;
  /** The server's default is `edit`. An older server rejects the field, so it is sent only for `ask`. */
  mode?: Mode;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

/** A change the agent proposes; nothing is written until the editor applies it (ADR-0006). */
export interface FileChange {
  /** Relative to the workspace, with forward slashes. */
  path: string;
  /** The content the agent read before changing it; absent for a new file. */
  original?: string;
  content: string;
}

/** Why a chat failed, when the editor can offer a next step for it (docs/protocol.md). */
export const FAILURE_CODES = ['ollama_unreachable', 'model_missing', 'step_limit', 'tool_errors', 'stopped'] as const;
export type FailureCode = (typeof FAILURE_CODES)[number];

export interface ChatResult {
  success: boolean;
  response?: string;
  error?: string;
  /**
   * One of {@link FAILURE_CODES} from this server version; a newer server may send others,
   * and older ones send none, so the extension falls back to the `error` text.
   */
  errorCode?: string;
  cancelled: boolean;
  steps: number;
  toolErrors: number;
  filesWritten: string[];
  changes: FileChange[];
  /**
   * Problems the changes leave in Python code (ADR-0014), also listed at the end of
   * `response`. Older servers do not send it.
   */
  problems?: string[];
  usage: Usage;
  elapsedSeconds: number;
}

export interface CancelParams {
  id: RequestId;
}

export interface CancelResult {
  cancelled: boolean;
}

export interface ApprovalRespondParams {
  approvalId: string;
  approved: boolean;
}

export interface ChatTextParams {
  chatId: RequestId;
  delta: string;
}

export const EVENT_KINDS = [
  'context_cut',
  'model_step',
  'tool_call',
  'tool_result',
  'invalid_reply',
  'answer',
  'failure',
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export interface ChatEventParams {
  chatId: RequestId;
  kind: EventKind;
  step: number;
  data: Record<string, unknown>;
}

export interface ApprovalRequestedParams {
  chatId: RequestId;
  approvalId: string;
  kind: 'command';
  command: string[];
  cwd: string;
}

// Runtime shapes. A shape lists each field with a check and whether it may be
// left out. Parsing from the server ignores fields it does not know, so a
// newer server can add fields; the contract test checks strictly.

type Check = (value: unknown) => boolean;
type Shape = Record<string, { check: Check; optional?: boolean }>;

type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isString: Check = (v) => typeof v === 'string';
const isBoolean: Check = (v) => typeof v === 'boolean';
const isNumber: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const isInteger: Check = (v) => Number.isInteger(v);
const isId: Check = (v) => typeof v === 'string' || Number.isInteger(v);
const isStrings: Check = (v) => Array.isArray(v) && v.every(isString);
const isStrategy: Check = (v) => v === 'constrained' || v === 'native';
const isMode: Check = (v) => v === 'ask' || v === 'edit';
const isTemperature: Check = (v) => isNumber(v) && (v as number) >= 0 && (v as number) <= 2;
const nested =
  (shape: Shape): Check =>
  (v) =>
    matches(shape, v);

const required = (check: Check) => ({ check });
const optional = (check: Check) => ({ check, optional: true });

export const SHAPES = {
  empty: {},
  initializeParams: {
    workspace: required(isString),
    model: optional(isString),
    strategy: optional(isStrategy),
    temperature: optional(isTemperature),
    allowCommands: optional(isBoolean),
    ollamaUrl: optional(isString),
    warmUp: optional(isBoolean),
    reviewChanges: optional(isBoolean),
  },
  initializeResult: {
    protocolVersion: required(isInteger),
    serverVersion: required(isString),
    workspace: required(isString),
    tools: required(isStrings),
  },
  chatParams: {
    prompt: required((v) => isString(v) && (v as string).length > 0),
    context: optional(isString),
    model: optional(isString),
    strategy: optional(isStrategy),
    temperature: optional(isTemperature),
    mode: optional(isMode),
  },
  chatResult: {
    success: required(isBoolean),
    response: optional(isString),
    error: optional(isString),
    errorCode: optional(isString),
    cancelled: required(isBoolean),
    steps: required(isInteger),
    toolErrors: required(isInteger),
    filesWritten: required(isStrings),
    changes: required(
      (v) =>
        Array.isArray(v) &&
        v.every((change) =>
          matches({ path: required(isString), original: optional(isString), content: required(isString) }, change)
        )
    ),
    problems: optional(isStrings),
    usage: required(
      nested({
        inputTokens: required(isInteger),
        outputTokens: required(isInteger),
        totalTokens: required(isInteger),
      })
    ),
    elapsedSeconds: required(isNumber),
  },
  cancelParams: { id: required(isId) },
  cancelResult: { cancelled: required(isBoolean) },
  approvalRespondParams: { approvalId: required(isString), approved: required(isBoolean) },
  chatTextParams: { chatId: required(isId), delta: required(isString) },
  chatEventParams: {
    chatId: required(isId),
    kind: required((v) => (EVENT_KINDS as readonly unknown[]).includes(v)),
    step: required(isInteger),
    data: required(isObject),
  },
  approvalRequestedParams: {
    chatId: required(isId),
    approvalId: required(isString),
    kind: required((v) => v === 'command'),
    command: required((v) => isStrings(v) && (v as string[]).length > 0),
    cwd: required(isString),
  },
} satisfies Record<string, Shape>;

/** Requests the extension sends: their parameters and results (`null` for shutdown). */
export const REQUESTS = {
  initialize: { params: SHAPES.initializeParams, result: SHAPES.initializeResult },
  chat: { params: SHAPES.chatParams, result: SHAPES.chatResult },
  cancel: { params: SHAPES.cancelParams, result: SHAPES.cancelResult },
  'approval/respond': { params: SHAPES.approvalRespondParams, result: SHAPES.empty },
  shutdown: { params: SHAPES.empty, result: null },
} as const;

/** Notifications the server sends, and their parameters. */
export const NOTIFICATIONS = {
  'chat/text': SHAPES.chatTextParams,
  'chat/event': SHAPES.chatEventParams,
  'approval/requested': SHAPES.approvalRequestedParams,
} as const;

export type Method = keyof typeof REQUESTS;
export type NotificationMethod = keyof typeof NOTIFICATIONS;

/**
 * Whether `value` has every required field of `shape`, each passing its check.
 * With `strict`, a field the shape does not list also fails.
 */
export function matches(shape: Shape, value: unknown, strict = false): boolean {
  if (!isObject(value)) return false;
  for (const [name, field] of Object.entries(shape)) {
    const present = value[name] !== undefined;
    if (!present ? !field.optional : !field.check(value[name])) return false;
  }
  return !strict || Object.keys(value).every((name) => name in shape);
}

/** A message from the server, sorted by kind. Anything else parses to undefined. */
export type ServerMessage =
  | { kind: 'result'; id: RequestId; result: unknown }
  | { kind: 'error'; id: RequestId | null; code: number; message: string }
  | { kind: 'notification'; method: 'chat/text'; params: ChatTextParams }
  | { kind: 'notification'; method: 'chat/event'; params: ChatEventParams }
  | { kind: 'notification'; method: 'approval/requested'; params: ApprovalRequestedParams };

/** Reads one parsed JSON line from the server. A result is checked by the caller, who knows its method. */
export function parseServerMessage(raw: unknown): ServerMessage | undefined {
  if (!isObject(raw) || raw.jsonrpc !== '2.0') return undefined;
  if (typeof raw.method === 'string') {
    const method = raw.method as NotificationMethod;
    const shape = NOTIFICATIONS[method];
    if (!shape || raw.id !== undefined || !matches(shape, raw.params)) return undefined;
    return { kind: 'notification', method, params: raw.params } as ServerMessage;
  }
  if (isObject(raw.error)) {
    const { code, message } = raw.error;
    if (!isInteger(code) || !isString(message)) return undefined;
    if (raw.id !== null && !isId(raw.id)) return undefined;
    return { kind: 'error', id: raw.id as RequestId | null, code: code as number, message: message as string };
  }
  if ('result' in raw && isId(raw.id)) {
    return { kind: 'result', id: raw.id as RequestId, result: raw.result };
  }
  return undefined;
}

/** Whether `result` has the shape `method` returns. */
export function isResultOf(method: Method, result: unknown, strict = false): boolean {
  const shape = REQUESTS[method].result;
  return shape === null ? result === null : matches(shape, result, strict);
}

/** A request line, ready to write. */
export function requestLine(id: RequestId, method: Method, params: object = {}): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
}
