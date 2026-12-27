/**
 * The extension's side of the agent protocol (ADR-0005, docs/protocol.md).
 *
 * One `AgentClient` per window owns at most one `lca serve --stdio` process.
 * The process starts with `prepare()` or the first chat, and stays for the
 * next ones. If it
 * dies, the requests waiting on it fail with a reason, and the next chat
 * starts a new process after a delay that grows with each failure in a row:
 * 1 s, 2 s, 4 s and so on up to 30 s. A process that ran for a minute
 * resets the count.
 *
 * Nothing here imports `vscode`: the process, the clock and the approval
 * dialog are passed in, so the tests drive the client with a fake process.
 */

import { LineDecoder } from './jsonLines';
import {
  ApprovalRequestedParams,
  ChatEventParams,
  ChatParams,
  ChatResult,
  ErrorCode,
  InitializeParams,
  InitializeResult,
  isResultOf,
  Method,
  PROTOCOL_VERSION,
  parseServerMessage,
  RequestId,
  requestLine,
  ServerMessage,
} from './protocol';

/** The parts of a child process the client uses; `child_process.spawn` returns one. */
export interface AgentProcess {
  readonly stdin: NodeJS.WritableStream;
  readonly stdout: NodeJS.ReadableStream;
  readonly stderr: NodeJS.ReadableStream;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export type Spawn = (command: string, args: string[], options: { cwd: string }) => AgentProcess;

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface AgentClientOptions {
  pythonPath: string;
  /** Where the process runs; also the default workspace. */
  cwd: string;
  init: InitializeParams;
  spawn: Spawn;
  /** Ask the user whether to run a command. Resolves to true only for an explicit yes. */
  approve(request: ApprovalRequestedParams): Promise<boolean>;
  log?(line: string): void;
  clock?: Clock;
}

export interface ChatHandlers {
  onText?(delta: string): void;
  onEvent?(event: ChatEventParams): void;
  /**
   * Ask the user whether to run one of this chat's commands, in place of the
   * client's `approve`, so the dialog and the run's timeline know which
   * request asked (ADR-0026). Resolves to true only for an explicit yes.
   */
  approve?(request: ApprovalRequestedParams): Promise<boolean>;
}

/** A failure the user should read: the agent could not start, died, or refused a request. */
export class AgentError extends Error {
  constructor(
    message: string,
    /** The JSON-RPC error code, when the server sent one. */
    readonly code?: number
  ) {
    super(message);
    this.name = 'AgentError';
  }
}

export const STOPPED = 'Stopped by the user.';

export const BACKOFF = { firstMs: 1_000, maxMs: 30_000, stableMs: 60_000 } as const;

/** How long to wait before the next start, after `failures` failures in a row. */
export function restartDelay(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(BACKOFF.firstMs * 2 ** (failures - 1), BACKOFF.maxMs);
}

/** The arguments for Python that start the server. */
export const SERVER_ARGS = ['-m', 'lca', 'serve', '--stdio'];

export interface ExitInfo {
  code: number | null;
  signal: string | null;
  stderr: string;
  pythonPath: string;
}

/** Why the agent process ended, in words a user can act on. */
export function describeExit(exit: ExitInfo): string {
  if (/No module named '?lca'?/.test(exit.stderr)) {
    return (
      `${exit.pythonPath} cannot run the agent because the lca package is not installed for it. ` +
      'Install it (see the Quick start in the README), then set localCodeAssistant.pythonPath ' +
      'to the Python that `lca doctor` shows.'
    );
  }
  const how = exit.signal ? `was stopped by signal ${exit.signal}` : `exited with code ${exit.code}`;
  return `The agent ${how}. See the Local Code Assistant output for details.`;
}

function stoppedResult(): ChatResult {
  return {
    success: false,
    cancelled: true,
    error: STOPPED,
    errorCode: 'stopped',
    steps: 0,
    toolErrors: 0,
    filesWritten: [],
    changes: [],
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    elapsedSeconds: 0,
  };
}

interface Pending {
  method: Method;
  resolve(result: unknown): void;
  reject(error: Error): void;
}

interface ConnectionHooks {
  notify(message: ServerMessage & { kind: 'notification' }): void;
  closed(connection: Connection): void;
  log(line: string): void;
}

const STDERR_TAIL_CHARS = 4_000;

/** One running server process and the requests waiting on it. */
class Connection {
  private readonly pending = new Map<RequestId, Pending>();
  private readonly decoder = new LineDecoder();
  private stderrTail = '';
  private failure?: Error;
  /** Set once `shutdown` was sent: the exit that follows is expected. */
  shuttingDown = false;
  readonly exited: Promise<void>;

  constructor(
    private readonly process: AgentProcess,
    private readonly pythonPath: string,
    private readonly hooks: ConnectionHooks,
    readonly startedAt: number
  ) {
    let markExited: () => void = () => undefined;
    this.exited = new Promise((resolve) => (markExited = resolve));
    process.stdout.setEncoding('utf8');
    process.stdout.on('data', (chunk: string) => {
      for (const line of this.decoder.push(chunk, () => hooks.log('[agent] Dropped a line over 16 MiB.'))) {
        this.receive(line);
      }
    });
    process.stderr.setEncoding('utf8');
    process.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL_CHARS);
      hooks.log(chunk.replace(/\n$/, ''));
    });
    process.stdin.on('error', (error: Error) => hooks.log(`[agent] stdin: ${error.message}`));
    process.on('error', (error) => {
      this.close(
        new AgentError(`Could not start ${pythonPath}: ${error.message}. Check localCodeAssistant.pythonPath.`)
      );
      markExited();
    });
    process.on('exit', (code, signal) => {
      hooks.log(`[agent] Exited (code ${code}, signal ${signal}).`);
      this.close(new AgentError(describeExit({ code, signal, stderr: this.stderrTail, pythonPath })));
      markExited();
    });
  }

  get alive(): boolean {
    return this.failure === undefined;
  }

  request(id: RequestId, method: Method, params: object = {}): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject });
      this.process.stdin.write(requestLine(id, method, params));
    });
  }

  /** Ask the server to stop, and kill it if it has not exited after `timeoutMs`. */
  async shutdown(id: RequestId, timeoutMs: number): Promise<void> {
    this.shuttingDown = true;
    if (this.alive) {
      this.request(id, 'shutdown').catch(() => undefined);
      this.process.stdin.end();
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), timeoutMs)));
    const exited = await Promise.race([this.exited.then(() => true), timeout]);
    clearTimeout(timer);
    if (!exited) {
      this.hooks.log('[agent] Did not exit after shutdown; killing it.');
      this.process.kill('SIGKILL');
    }
  }

  kill(): void {
    this.process.kill('SIGKILL');
  }

  private receive(line: string): void {
    if (!line.trim()) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      this.hooks.log(`[agent] Not JSON on stdout: ${line.slice(0, 200)}`);
      return;
    }
    const message = parseServerMessage(raw);
    if (!message) {
      this.hooks.log(`[agent] Ignored a message that does not match the protocol: ${line.slice(0, 200)}`);
      return;
    }
    if (message.kind === 'notification') {
      this.hooks.notify(message);
      return;
    }
    const id = message.id;
    if (id === null) {
      if (message.kind === 'error') this.hooks.log(`[agent] Error ${message.code}: ${message.message}`);
      return;
    }
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if (message.kind === 'error') {
      pending.reject(new AgentError(message.message, message.code));
    } else if (!isResultOf(pending.method, message.result)) {
      pending.reject(new AgentError(`The agent sent an unexpected result for ${pending.method}.`));
    } else {
      pending.resolve(message.result);
    }
  }

  private close(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    this.hooks.closed(this);
  }
}

export class AgentClient {
  private connection?: Promise<Connection>;
  private current?: Connection;
  private nextId = 1;
  private failures = 0;
  private notBefore = 0;
  private disposed = false;
  private readonly chats = new Map<RequestId, ChatHandlers>();
  private readonly clock: Clock;
  private readonly log: (line: string) => void;

  constructor(private readonly options: AgentClientOptions) {
    this.clock = options.clock ?? realClock;
    this.log = options.log ?? (() => undefined);
  }

  /** Whether a server process is running now. */
  get running(): boolean {
    return this.current?.alive ?? false;
  }

  /**
   * Starts the process now, so the model loads (the `warmUp` of `initialize`)
   * while the user is still typing. Failures are logged, not thrown: the
   * first chat reports them.
   */
  async prepare(): Promise<void> {
    try {
      await this.connect();
    } catch (error) {
      this.log(`[agent] Could not start: ${(error as Error).message}`);
    }
  }

  /**
   * Runs one chat and resolves to its result. Aborting `signal` stops the
   * chat; the result then has `cancelled` set. Rejects with an
   * {@link AgentError} when the agent cannot start, dies, or refuses.
   */
  async chat(params: ChatParams, handlers: ChatHandlers = {}, signal?: AbortSignal): Promise<ChatResult> {
    const connection = await this.connect();
    if (signal?.aborted) return stoppedResult();
    const id = this.nextId++;
    const stop = () => {
      this.log(`[agent] Stopping chat ${id}.`);
      connection.request(this.nextId++, 'cancel', { id }).catch((error: Error) => this.log(`[agent] ${error.message}`));
    };
    this.chats.set(id, handlers);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      return (await connection.request(id, 'chat', params)) as ChatResult;
    } catch (error) {
      if (error instanceof AgentError && error.code === ErrorCode.Busy) {
        throw new AgentError('The agent is still working on another request. Stop it first.', error.code);
      }
      throw error;
    } finally {
      signal?.removeEventListener('abort', stop);
      this.chats.delete(id);
    }
  }

  /** Stops the process: `shutdown`, then a kill if it has not exited within `timeoutMs`. */
  async dispose(timeoutMs = 2_000): Promise<void> {
    this.disposed = true;
    const connection = this.connection;
    this.connection = undefined;
    const started = await connection?.catch(() => undefined);
    await started?.shutdown(this.nextId++, timeoutMs);
  }

  private connect(): Promise<Connection> {
    if (this.disposed) return Promise.reject(new AgentError('The agent client was closed.'));
    if (!this.connection) {
      const starting = this.start();
      this.connection = starting;
      starting.catch(() => {
        if (this.connection === starting) this.connection = undefined;
      });
    }
    return this.connection;
  }

  private async start(): Promise<Connection> {
    const wait = this.notBefore - this.clock.now();
    if (wait > 0) {
      this.log(`[agent] Starting again in ${Math.ceil(wait / 1000)} s.`);
      await this.clock.sleep(wait);
    }
    const { pythonPath, cwd } = this.options;
    this.log(`[agent] Starting ${pythonPath} ${SERVER_ARGS.join(' ')} in ${cwd}`);
    let process: AgentProcess;
    try {
      process = this.options.spawn(pythonPath, SERVER_ARGS, { cwd });
    } catch (error) {
      this.recordFailure(this.clock.now());
      throw new AgentError(`Could not start ${pythonPath}: ${(error as Error).message}`);
    }
    const connection = new Connection(
      process,
      pythonPath,
      {
        notify: (message) => this.route(connection, message),
        closed: (closed) => this.closed(closed),
        log: this.log,
      },
      this.clock.now()
    );
    this.current = connection;
    let result: InitializeResult;
    try {
      result = (await connection.request(this.nextId++, 'initialize', this.options.init)) as InitializeResult;
      if (result.protocolVersion !== PROTOCOL_VERSION) {
        throw new AgentError(
          `The agent speaks protocol ${result.protocolVersion}, but this extension needs ${PROTOCOL_VERSION}. ` +
            'Update the extension and the lca package together.'
        );
      }
    } catch (error) {
      // A process that could not be initialised is of no use: do not leave it running.
      connection.kill();
      throw error;
    }
    this.log(`[agent] lca ${result.serverVersion} ready in ${result.workspace}; tools: ${result.tools.join(', ')}`);
    return connection;
  }

  private closed(connection: Connection): void {
    if (!connection.shuttingDown) this.recordFailure(connection.startedAt);
    if (this.current !== connection) return;
    // Forget the process so that the next chat starts a new one.
    this.current = undefined;
    this.connection = undefined;
  }

  private recordFailure(startedAt: number): void {
    const now = this.clock.now();
    this.failures = now - startedAt >= BACKOFF.stableMs ? 1 : this.failures + 1;
    this.notBefore = now + restartDelay(this.failures);
  }

  private route(connection: Connection, message: ServerMessage & { kind: 'notification' }): void {
    switch (message.method) {
      case 'chat/text':
        this.chats.get(message.params.chatId)?.onText?.(message.params.delta);
        return;
      case 'chat/event':
        this.chats.get(message.params.chatId)?.onEvent?.(message.params);
        return;
      case 'approval/requested': {
        const request = message.params;
        const chat = this.chats.get(request.chatId);
        // A command of no running chat is refused without asking.
        const asking = chat
          ? Promise.resolve().then(() => (chat.approve ? chat.approve(request) : this.options.approve(request)))
          : Promise.resolve(false);
        asking
          .catch((error: Error) => {
            this.log(`[agent] Approval failed: ${error.message}`);
            return false;
          })
          .then((approved) => {
            this.log(`[agent] ${approved ? 'Approved' : 'Refused'}: ${request.command.join(' ')}`);
            return connection.request(this.nextId++, 'approval/respond', { approvalId: request.approvalId, approved });
          })
          .catch((error: Error) => this.log(`[agent] ${error.message}`));
        return;
      }
    }
  }
}
