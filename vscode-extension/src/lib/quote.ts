/**
 * Showing a command exactly as it will run, for the approval dialog (ADR-0008).
 *
 * The agent runs a program with a list of arguments and no shell. The dialog
 * shows that list in shell syntax so the user can read where each argument
 * starts and ends. Control characters such as a newline are written as
 * escapes, so an argument cannot push part of itself out of sight.
 *
 * Below the command, the dialog says which step of which request asked for
 * it (ADR-0026).
 */

const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

function escape(char: string): string {
  const named: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t', '\\': '\\\\', "'": "\\'" };
  if (named[char]) return named[char];
  const code = char.codePointAt(0) ?? 0;
  return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`;
}

/** One argument in shell syntax: bare, in single quotes, or as `$'…'` when it holds control characters. */
export function quoteArgument(argument: string): string {
  if (PLAIN.test(argument)) return argument;
  if (!CONTROL.test(argument)) return `'${argument.replace(/'/g, `'\\''`)}'`;
  return `$'${Array.from(argument, (c) => (CONTROL.test(c) || c === '\\' || c === "'" ? escape(c) : c)).join('')}'`;
}

/** The whole command line, for display only: it is never passed to a shell. */
export function formatCommand(command: readonly string[]): string {
  return command.map(quoteArgument).join(' ');
}

/** Which request asked for a command, and at which of the agent's steps. */
export interface CommandOrigin {
  prompt: string;
  /** The agent step that asked, counted as the history counts steps. */
  step?: number;
}

const MAX_PROMPT_CHARS = 60;
const CONTROLS = new RegExp(CONTROL.source, 'g');

/** The request on one shortened line. Control characters become spaces, so the line cannot be broken or reordered. */
function oneLine(text: string): string {
  const line = text.replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim();
  return line.length > MAX_PROMPT_CHARS ? `${line.slice(0, MAX_PROMPT_CHARS - 1)}…` : line;
}

/**
 * The approval dialog's detail: the command first, then which step of which
 * request asked for it, the folder it runs in, and what Run means.
 */
export function approvalDetail(command: readonly string[], cwd: string, origin?: CommandOrigin): string {
  const prompt = origin ? oneLine(origin.prompt) : '';
  const asked = !prompt ? '' : origin?.step ? `Requested at step ${origin.step} of "${prompt}"\n` : `Requested for "${prompt}"\n`;
  return (
    `${formatCommand(command)}\n\n${asked}In: ${cwd}\n\n` +
    'It runs with your permissions, without a shell. Choose Run only if you know what it does.'
  );
}
