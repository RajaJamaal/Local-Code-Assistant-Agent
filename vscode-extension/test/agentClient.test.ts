// The agent client (ADR-0005) against a fake `lca serve --stdio` process.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import {
  AgentClient,
  AgentClientOptions,
  AgentError,
  AgentProcess,
  BACKOFF,
  describeExit,
  restartDelay,
  SERVER_ARGS,
} from '../src/lib/agentClient';
import { LineDecoder } from '../src/lib/jsonLines';
import { ApprovalRequestedParams, ChatResult, ErrorCode } from '../src/lib/protocol';

type Message = { id?: number; method?: string; params?: Record<string, unknown> };

function chatResult(overrides: Partial<ChatResult> = {}): ChatResult {
  return {
    success: true,
    response: 'Done.',
    cancelled: false,
    steps: 1,
    toolErrors: 0,
    filesWritten: [],
    changes: [],
    usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
    elapsedSeconds: 1.5,
    ...overrides,
  };
}

/** A fake server process. `onRequest` answers each request; the default answers like lca would. */
class FakeProcess extends EventEmitter implements AgentProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly received: Message[] = [];
  killedWith?: string;
  exited = false;

  constructor(public onRequest: (message: Message, process: FakeProcess) => void = defaultServer) {
    super();
    const decoder = new LineDecoder();
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk: string) => {
      for (const line of decoder.push(chunk)) {
        const message = JSON.parse(line) as Message;
        this.received.push(message);
        this.onRequest(message, this);
      }
    });
  }

  send(message: object): void {
    this.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  reply(id: number | undefined, result: unknown): void {
    this.send({ id, result });
  }

  exit(code: number | null, signal: string | null = null): void {
    if (this.exited) return;
    this.exited = true;
    setImmediate(() => this.emit('exit', code, signal));
  }

  kill(signal = 'SIGTERM'): boolean {
    this.killedWith = signal;
    this.exit(null, signal);
    return true;
  }

  methods(): string[] {
    return this.received.map((m) => m.method ?? '');
  }
}

function defaultServer(message: Message, process: FakeProcess): void {
  switch (message.method) {
    case 'initialize':
      process.reply(message.id, { protocolVersion: 1, serverVersion: '0.1.0', workspace: '/w', tools: ['read_file'] });
      return;
    case 'chat':
      process.reply(message.id, chatResult({ response: `echo ${message.params?.prompt}` }));
      return;
    case 'shutdown':
      process.reply(message.id, null);
      process.exit(0);
      return;
    default:
      process.reply(message.id, {});
  }
}

/** A clock that only moves when told, and records each sleep. */
class FakeClock {
  time = 1_000_000;
  sleeps: number[] = [];
  now = () => this.time;
  sleep = async (ms: number) => {
    this.sleeps.push(ms);
    this.time += ms;
  };
}

function setup(options: Partial<AgentClientOptions> & { processes?: FakeProcess[] } = {}) {
  const spawned: Array<{ command: string; args: string[]; cwd: string; process: FakeProcess }> = [];
  const queue = options.processes ?? [];
  const logs: string[] = [];
  const clock = new FakeClock();
  const approvals: ApprovalRequestedParams[] = [];
  const client = new AgentClient({
    pythonPath: '/venv/bin/python',
    cwd: '/w',
    init: { workspace: '/w', model: 'phi4-mini:3.8b', warmUp: true },
    spawn: (command, args, { cwd }) => {
      const process = queue.shift() ?? new FakeProcess();
      spawned.push({ command, args, cwd, process });
      return process;
    },
    approve: async (request) => {
      approvals.push(request);
      return true;
    },
    log: (line) => logs.push(line),
    clock,
    ...options,
  });
  return { client, spawned, logs, clock, approvals };
}

async function until(condition: () => boolean, what = 'condition'): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test('one process serves every chat, started by the first one', async () => {
  const { client, spawned } = setup();
  assert.equal(spawned.length, 0, 'nothing starts before a chat');
  assert.equal((await client.chat({ prompt: 'one' })).response, 'echo one');
  assert.equal((await client.chat({ prompt: 'two' })).response, 'echo two');
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].command, '/venv/bin/python');
  assert.deepEqual(spawned[0].args, SERVER_ARGS);
  assert.equal(spawned[0].cwd, '/w');
  const [init, ...rest] = spawned[0].process.received;
  assert.deepEqual(init.params, { workspace: '/w', model: 'phi4-mini:3.8b', warmUp: true });
  assert.deepEqual(
    rest.map((m) => m.method),
    ['chat', 'chat']
  );
  const ids = spawned[0].process.received.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length, 'request ids are unique');
});

test('prepare starts the process early, and the chat uses it', async () => {
  const { client, spawned } = setup();
  await client.prepare();
  assert.equal(client.running, true);
  assert.deepEqual(spawned[0].process.methods(), ['initialize']);
  await client.chat({ prompt: 'x' });
  assert.equal(spawned.length, 1);
});

test('prepare logs a failure instead of throwing it', async () => {
  const broken = new FakeProcess(() => undefined);
  const { client, logs } = setup({ processes: [broken] });
  const preparing = client.prepare();
  setImmediate(() => broken.emit('error', new Error('spawn python3 ENOENT')));
  await preparing;
  assert.ok(logs.some((l) => l.includes('Could not start') && l.includes('ENOENT')));
});

test('text and events reach the handlers of their own chat', async () => {
  const process = new FakeProcess((message, p) => {
    if (message.method !== 'chat') return defaultServer(message, p);
    p.send({ method: 'chat/event', params: { chatId: message.id, kind: 'model_step', step: 1, data: { seconds: 2 } } });
    p.send({ method: 'chat/text', params: { chatId: 999, delta: 'not mine' } });
    p.send({ method: 'chat/text', params: { chatId: message.id, delta: 'Hel' } });
    p.send({ method: 'chat/text', params: { chatId: message.id, delta: 'lo' } });
    p.reply(message.id, chatResult({ response: 'Hello' }));
  });
  const { client } = setup({ processes: [process] });
  const text: string[] = [];
  const kinds: string[] = [];
  const result = await client.chat({ prompt: 'hi' }, { onText: (d) => text.push(d), onEvent: (e) => kinds.push(e.kind) });
  assert.equal(text.join(''), 'Hello');
  assert.deepEqual(kinds, ['model_step']);
  assert.equal(result.response, 'Hello');
});

test('aborting sends cancel for that chat, and the chat returns its cancelled result', async () => {
  const process = new FakeProcess((message, p) => {
    if (message.method === 'cancel') {
      const chatId = message.params?.id as number;
      p.reply(chatId, chatResult({ success: false, cancelled: true, error: 'Stopped by the user.', response: undefined }));
      p.reply(message.id, { cancelled: true });
    } else if (message.method !== 'chat') {
      defaultServer(message, p);
    }
  });
  const { client } = setup({ processes: [process] });
  const controller = new AbortController();
  const chat = client.chat({ prompt: 'slow' }, {}, controller.signal);
  await until(() => process.methods().includes('chat'), 'the chat request');
  controller.abort();
  const result = await chat;
  assert.equal(result.cancelled, true);
  const cancel = process.received.find((m) => m.method === 'cancel');
  const chatRequest = process.received.find((m) => m.method === 'chat');
  assert.deepEqual(cancel?.params, { id: chatRequest?.id });
});

test('a chat stopped before the agent was ready is never sent', async () => {
  const { client, spawned } = setup();
  const controller = new AbortController();
  const chat = client.chat({ prompt: 'x' }, {}, controller.signal);
  controller.abort();
  assert.equal((await chat).cancelled, true);
  assert.deepEqual(spawned[0].process.methods(), ['initialize']);
});

test('commands run only after the user approves them', async () => {
  const request = (chatId: unknown) => ({
    method: 'approval/requested',
    params: { chatId, approvalId: 'a1', kind: 'command', command: ['python3', '-V'], cwd: '/w' },
  });
  const process = new FakeProcess((message, p) => {
    if (message.method === 'chat') p.send(request(message.id));
    else if (message.method === 'approval/respond') {
      p.reply(message.id, {});
      p.reply(p.received.find((m) => m.method === 'chat')?.id, chatResult());
    } else defaultServer(message, p);
  });
  const { client, approvals } = setup({ processes: [process] });
  await client.chat({ prompt: 'run' });
  assert.deepEqual(approvals[0].command, ['python3', '-V']);
  assert.deepEqual(process.received.find((m) => m.method === 'approval/respond')?.params, {
    approvalId: 'a1',
    approved: true,
  });
});

test("a chat's own approver is asked in place of the client's", async () => {
  const process = new FakeProcess((message, p) => {
    if (message.method === 'chat') {
      p.send({ method: 'approval/requested', params: { chatId: message.id, approvalId: 'a1', kind: 'command', command: ['git', 'push'], cwd: '/w' } });
    } else if (message.method === 'approval/respond') {
      p.reply(message.id, {});
      p.reply(p.received.find((m) => m.method === 'chat')?.id, chatResult());
    } else defaultServer(message, p);
  });
  const { client, approvals } = setup({ processes: [process] });
  const asked: string[][] = [];
  await client.chat(
    { prompt: 'push it' },
    {
      approve: async (request) => {
        asked.push(request.command);
        return false;
      },
    }
  );
  assert.deepEqual(asked, [['git', 'push']]);
  assert.equal(approvals.length, 0, "the client's approver is not asked");
  assert.deepEqual(process.received.find((m) => m.method === 'approval/respond')?.params, { approvalId: 'a1', approved: false });
});

test('a failing or unknown approval is a refusal', async () => {
  const process = new FakeProcess((message, p) => {
    if (message.method === 'chat') {
      p.send({ method: 'approval/requested', params: { chatId: 12345, approvalId: 'stale', kind: 'command', command: ['git', 'status'], cwd: '/w' } });
      p.send({ method: 'approval/requested', params: { chatId: message.id, approvalId: 'mine', kind: 'command', command: ['git', 'status'], cwd: '/w' } });
    } else if (message.method === 'approval/respond') {
      p.reply(message.id, {});
      if (p.methods().filter((m) => m === 'approval/respond').length === 2) {
        p.reply(p.received.find((m) => m.method === 'chat')?.id, chatResult());
      }
    } else defaultServer(message, p);
  });
  const { client, approvals } = setup({
    processes: [process],
    approve: async () => {
      throw new Error('dialog closed');
    },
  });
  await client.chat({ prompt: 'run' });
  assert.equal(approvals.length, 0);
  const answers = process.received.filter((m) => m.method === 'approval/respond').map((m) => m.params);
  assert.deepEqual(
    answers.sort((a, b) => String(a?.approvalId).localeCompare(String(b?.approvalId))),
    [
      { approvalId: 'mine', approved: false },
      { approvalId: 'stale', approved: false },
    ]
  );
});

test('a crash fails the running chat, and the next chat restarts with a growing delay', async () => {
  const crashing = () =>
    new FakeProcess((message, p) => {
      if (message.method === 'chat') {
        p.stderr.write('Traceback: boom\n');
        setImmediate(() => p.exit(1));
      } else defaultServer(message, p);
    });
  const { client, spawned, clock } = setup({ processes: [crashing(), crashing(), crashing()] });
  await assert.rejects(client.chat({ prompt: 'a' }), /exited with code 1/);
  assert.equal(client.running, false);
  await assert.rejects(client.chat({ prompt: 'b' }), /exited with code 1/);
  await assert.rejects(client.chat({ prompt: 'c' }), /exited with code 1/);
  assert.equal((await client.chat({ prompt: 'd' })).response, 'echo d');
  assert.equal(spawned.length, 4);
  assert.deepEqual(clock.sleeps, [1_000, 2_000, 4_000]);
});

test('the restart delay doubles up to 30 s, and resets after a minute of uptime', async () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(restartDelay), [0, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  const { client, clock, spawned } = setup();
  await client.chat({ prompt: 'a' });
  // The process ran for a minute before it died: a fresh start, after the shortest delay.
  clock.time += BACKOFF.stableMs;
  spawned[0].process.exit(1);
  await until(() => !client.running, 'the exit');
  await client.chat({ prompt: 'b' });
  assert.equal(spawned.length, 2);
  assert.deepEqual(clock.sleeps, [1_000]);
});

test('a missing interpreter or lca package gets an actionable message', async () => {
  const missing = new FakeProcess(() => undefined);
  const noLca = new FakeProcess(() => undefined);
  const { client } = setup({ processes: [missing, noLca] });
  const first = client.chat({ prompt: 'x' });
  setImmediate(() => missing.emit('error', Object.assign(new Error('spawn /venv/bin/python ENOENT'), { code: 'ENOENT' })));
  await assert.rejects(first, /Could not start \/venv\/bin\/python.*Check localCodeAssistant.pythonPath/);
  const second = client.chat({ prompt: 'x' });
  await until(() => noLca.received.length > 0, 'initialize');
  noLca.stderr.write("/venv/bin/python: No module named lca\n");
  setImmediate(() => noLca.exit(1));
  await assert.rejects(second, /lca package is not installed.*the Python that `lca doctor` shows/);
});

test('JSON-RPC errors become AgentErrors with their code', async () => {
  const process = new FakeProcess((message, p) => {
    if (message.method === 'chat') {
      const busy = message.params?.prompt === 'busy';
      p.send({
        id: message.id,
        error: busy
          ? { code: ErrorCode.Busy, message: 'A chat is already running' }
          : { code: ErrorCode.InvalidParams, message: 'prompt: too short' },
      });
    } else defaultServer(message, p);
  });
  const { client } = setup({ processes: [process] });
  await assert.rejects(client.chat({ prompt: 'busy' }), (error: AgentError) => {
    assert.equal(error.code, ErrorCode.Busy);
    assert.match(error.message, /Stop it first/);
    return true;
  });
  await assert.rejects(client.chat({ prompt: 'bad' }), /prompt: too short/);
  assert.equal(client.running, true, 'an error response does not end the process');
});

test('a process that cannot be initialised is killed', async () => {
  const badWorkspace = new FakeProcess((message, p) =>
    p.send({ id: message.id, error: { code: ErrorCode.InvalidParams, message: 'workspace: not a folder' } })
  );
  const oldProtocol = new FakeProcess((message, p) =>
    p.reply(message.id, { protocolVersion: 0, serverVersion: '0.0.1', workspace: '/w', tools: [] })
  );
  const { client } = setup({ processes: [badWorkspace, oldProtocol] });
  await assert.rejects(client.chat({ prompt: 'x' }), /workspace: not a folder/);
  assert.equal(badWorkspace.killedWith, 'SIGKILL');
  await assert.rejects(client.chat({ prompt: 'x' }), /protocol 0, but this extension needs 1/);
  assert.equal(oldProtocol.killedWith, 'SIGKILL');
});

test('dispose shuts the process down, and kills it if it does not exit', async () => {
  const polite = new FakeProcess();
  const stubborn = new FakeProcess((message, p) => (message.method === 'shutdown' ? undefined : defaultServer(message, p)));
  const first = setup({ processes: [polite] });
  await first.client.chat({ prompt: 'x' });
  await first.client.dispose();
  assert.deepEqual(polite.methods().slice(-1), ['shutdown']);
  assert.equal(polite.killedWith, undefined);
  await assert.rejects(first.client.chat({ prompt: 'y' }), /closed/);
  assert.deepEqual(first.clock.sleeps, [], 'a clean shutdown is not a failure');

  const second = setup({ processes: [stubborn] });
  await second.client.chat({ prompt: 'x' });
  await second.client.dispose(50);
  assert.equal(stubborn.killedWith, 'SIGKILL');
});

test('lines that are not protocol messages are logged and skipped', async () => {
  const process = new FakeProcess((message, p) => {
    if (message.method === 'chat') {
      p.stdout.write('warning: something printed\n');
      p.send({ method: 'chat/text', params: { chatId: message.id } });
    }
    defaultServer(message, p);
  });
  const { client, logs } = setup({ processes: [process] });
  assert.equal((await client.chat({ prompt: 'x' })).success, true);
  assert.ok(logs.some((l) => l.includes('Not JSON on stdout: warning')));
  assert.ok(logs.some((l) => l.includes('does not match the protocol')));
});

test('describeExit names the signal or the exit code', () => {
  const base = { stderr: '', pythonPath: 'python3' };
  assert.match(describeExit({ ...base, code: null, signal: 'SIGKILL' }), /stopped by signal SIGKILL/);
  assert.match(describeExit({ ...base, code: 2, signal: null }), /exited with code 2/);
});
