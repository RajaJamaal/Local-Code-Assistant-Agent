/**
 * The CLI's command line (audit PERF-3).
 *
 * The context, which can hold whole files, is never an argument: it goes to
 * the CLI's stdin (`--context-stdin`). An argument is capped at 128 KiB on
 * Linux and other users can read it in `ps`.
 */

export interface CliOptions {
  cliPath: string;
  backend: string;
  model: string;
  temperature?: number;
  query: string;
}

export function buildCliArgs(options: CliOptions): string[] {
  const args = [options.cliPath, '--backend', options.backend, '--model', options.model, '--json', '--context-stdin'];
  if (typeof options.temperature === 'number') {
    args.push('--temperature', options.temperature.toString());
  }
  // `--` ends the options, so a prompt such as "--help" stays a prompt.
  args.push('--', options.query);
  return args;
}
