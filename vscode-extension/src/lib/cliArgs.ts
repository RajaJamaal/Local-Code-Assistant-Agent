/**
 * The agent's command line: `python -m lca run …`.
 *
 * The context, which can hold whole files, is never an argument: it goes to
 * the agent's stdin (`--context-stdin`, audit PERF-3). An argument is capped
 * at 128 KiB on Linux and other users can read it in `ps`.
 */

export interface AgentOptions {
  model: string;
  strategy: string;
  temperature?: number;
  query: string;
}

/** Arguments for the Python interpreter that runs the agent. */
export function buildAgentArgs(options: AgentOptions): string[] {
  const args = ['-m', 'lca', 'run', '--json', '--context-stdin', '--model', options.model, '--strategy', options.strategy];
  if (typeof options.temperature === 'number') {
    args.push('--temperature', options.temperature.toString());
  }
  // `--` ends the options, so a prompt such as "--help" stays a prompt.
  args.push('--', options.query);
  return args;
}
