/** One line for each `chat/event`, for the Local Code Assistant output channel. */

import { ChatEventParams } from './protocol';
import { mainArgument } from './timeline';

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
