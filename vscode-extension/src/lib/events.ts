/** One line of progress for each `chat/event`, for the sidebar and the progress notification. */

import { ChatEventParams } from './protocol';

const MAX_ARGUMENT_CHARS = 60;

function shorten(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MAX_ARGUMENT_CHARS ? `${line.slice(0, MAX_ARGUMENT_CHARS - 1)}…` : line;
}

/** The argument that says most about a tool call: the file, or the program and its arguments. */
function mainArgument(args: unknown): string {
  if (typeof args !== 'object' || args === null) return '';
  const values = args as Record<string, unknown>;
  if (typeof values.program === 'string') {
    const rest = Array.isArray(values.arguments) ? values.arguments.filter((a) => typeof a === 'string') : [];
    return shorten([values.program, ...rest].join(' '));
  }
  for (const key of ['file_path', 'directory_path']) {
    if (typeof values[key] === 'string') return shorten(values[key] as string);
  }
  return '';
}

/** A short description of the event, or undefined for events not worth a line. */
export function describeEvent(event: ChatEventParams): string | undefined {
  const data = event.data;
  const step = `Step ${event.step}`;
  switch (event.kind) {
    case 'context_cut':
      return `Context cut to about ${Number(data.limit)} tokens (it had about ${Number(data.tokens)})`;
    case 'model_step':
      // Step 0 is the request gate, which decides whether the request asks for file changes.
      return event.step === 0
        ? `Read the request in ${Number(data.seconds)} s`
        : `${step}: the model replied in ${Number(data.seconds)} s`;
    case 'tool_call': {
      const argument = mainArgument(data.args);
      return `${step}: ${String(data.name)}${argument ? ` ${argument}` : ''}`;
    }
    case 'tool_result':
      return data.ok ? undefined : `${step}: ${String(data.name)} failed`;
    case 'invalid_reply':
      return `${step}: the reply was not a valid action; asking again`;
    case 'failure':
      return data.cancelled ? 'Stopped' : `Failed: ${String(data.error)}`;
    case 'answer':
      return undefined;
  }
}
