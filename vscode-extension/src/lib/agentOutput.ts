/**
 * Reading what the agent printed, and saying why a run failed.
 *
 * `lca run --json` prints one JSON object as its last line on stdout, on
 * success and on failure alike (audit BUG-3), and exits 1 when the task
 * failed. Anything else, such as a missing `lca` package or a timeout, is
 * described from the exit status and stderr.
 */

export interface AgentOutput {
  success: boolean;
  response?: string;
  error?: string;
  filesWritten: string[];
  steps?: number;
  elapsedSeconds?: number;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The agent's result from its stdout, or undefined if it printed none. */
export function parseAgentOutput(stdout: string): AgentOutput | undefined {
  const last = stdout.trim().split('\n').filter(Boolean).pop();
  if (!last) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(last);
  } catch {
    return undefined;
  }
  if (!isObject(payload) || typeof payload.success !== 'boolean') return undefined;
  const usage = isObject(payload.usage) ? payload.usage : undefined;
  return {
    success: payload.success,
    response: typeof payload.response === 'string' ? payload.response : undefined,
    error: typeof payload.error === 'string' ? payload.error : undefined,
    filesWritten: Array.isArray(payload.files_written)
      ? payload.files_written.filter((f): f is string => typeof f === 'string')
      : [],
    steps: asNumber(payload.steps),
    elapsedSeconds: asNumber(payload.elapsed_seconds),
    usage: usage && {
      promptTokens: asNumber(usage.input_tokens),
      completionTokens: asNumber(usage.output_tokens),
      totalTokens: asNumber(usage.total_tokens),
    },
  };
}

export interface ExitInfo {
  code: number | null;
  signal: string | null;
  stderr: string;
  pythonPath: string;
  /** Set when the extension stopped the agent because it ran too long. */
  timedOutAfterMs?: number;
}

/** Why the agent process ended without a result, in words a user can act on. */
export function describeFailure(exit: ExitInfo): string {
  if (exit.timedOutAfterMs !== undefined) {
    const seconds = Math.round(exit.timedOutAfterMs / 1000);
    return (
      `The agent did not finish within ${seconds} seconds and was stopped. ` +
      'A small model on a CPU is slow: try a shorter prompt or fewer @ files.'
    );
  }
  if (/No module named '?lca'?/.test(exit.stderr)) {
    return (
      `${exit.pythonPath} cannot run the agent because the lca package is not installed for it. ` +
      'Run `uv sync` in the Local Code Assistant repository, and set localCodeAssistant.pythonPath ' +
      'to its .venv/bin/python.'
    );
  }
  if (exit.signal) {
    return `The agent was stopped by signal ${exit.signal}.`;
  }
  return `The agent exited with code ${exit.code} without a result. See the Local Code Assistant output.`;
}
