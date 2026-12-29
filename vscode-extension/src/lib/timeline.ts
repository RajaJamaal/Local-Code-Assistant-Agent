/**
 * A run as a timeline (ADR-0016): one row per action, and the current action
 * for the header, built from the `chat/event` stream the agent already sends.
 *
 * A command's row also records the user's answer to its approval dialog, and
 * the header says when the run waits for that answer (ADR-0026).
 *
 * Every label and detail here is text from the model or from files. The
 * webview sets it with `textContent`, and the history renderer escapes it (SEC-3).
 */

import { ChatEventParams } from './protocol';

export type StepKind = 'list' | 'read' | 'edit' | 'write' | 'command' | 'tool' | 'retry' | 'context';

/** One row of the timeline. */
export interface TimelineStep {
  kind: StepKind;
  /** Short and neutral, so it reads the same while running and afterwards: "Read app.py". */
  label: string;
  /** The tool's output, at most {@link MAX_DETAIL_CHARS} characters, shown when the row is expanded. */
  detail?: string;
  /** True when the action failed. */
  failed?: boolean;
  /**
   * The user's answer to a command's approval dialog (ADR-0026). A refused
   * command is not marked failed: it never ran.
   */
  approval?: 'approved' | 'refused';
}

/** One model call: the request gate (step 0) or an agent step. */
export interface ModelTiming {
  step: number;
  seconds: number;
  inputTokens?: number;
  outputTokens?: number;
}

/** What changed after an event: a row added or updated, and the header's action. */
export interface TimelineUpdate {
  step?: { index: number; step: TimelineStep };
  action?: string;
}

/** The agent sends the first 500 characters of a tool's output; history keeps the same. */
export const MAX_DETAIL_CHARS = 500;
const MAX_ARGUMENT_CHARS = 60;

/** The header's action before the first event: the request gate is reading the request. */
export const FIRST_ACTION = 'Reading the request';
export const THINKING = 'Thinking';
export const WRITING = 'Writing the answer';

function shorten(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MAX_ARGUMENT_CHARS ? `${line.slice(0, MAX_ARGUMENT_CHARS - 1)}…` : line;
}

/** The argument that says most about a tool call: the file, the folder, or the command. */
export function mainArgument(args: unknown): string {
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

const TOOLS: Record<string, { kind: StepKind; row: string; doing: string }> = {
  list_directory: { kind: 'list', row: 'List', doing: 'Listing' },
  read_file: { kind: 'read', row: 'Read', doing: 'Reading' },
  edit_file: { kind: 'edit', row: 'Edit', doing: 'Editing' },
  write_file: { kind: 'write', row: 'Write', doing: 'Writing' },
  run_command: { kind: 'command', row: 'Run', doing: 'Running' },
};

function toolCall(name: string, args: unknown): { step: TimelineStep; action: string; target: string } {
  const argument = mainArgument(args);
  const tool = TOOLS[name];
  if (!tool) {
    const label = shorten(`${name}${argument ? ` ${argument}` : ''}`);
    return { step: { kind: 'tool', label }, action: `Using ${label}`, target: argument };
  }
  const target = argument || (tool.kind === 'list' ? '.' : '');
  return {
    step: { kind: tool.kind, label: `${tool.row} ${target}`.trim() },
    action: `${tool.doing} ${target}`.trim(),
    target,
  };
}

/** The timeline of one run. Feed it each `chat/event`; it keeps the rows for the history. */
export class Timeline {
  readonly steps: TimelineStep[] = [];
  readonly timings: ModelTiming[] = [];
  action = FIRST_ACTION;
  /** The row of the latest tool call, which its `tool_result` completes. */
  private pendingCall: number | undefined;
  /** That call's agent step, and its main argument, such as the command it runs. */
  private pendingStepNumber: number | undefined;
  private pendingTarget = '';
  /** The command row whose approval the user is being asked for. */
  private asked: number | undefined;

  /** The agent's model steps, without the request gate. */
  get modelSteps(): number {
    return this.timings.filter((t) => t.step > 0).length;
  }

  /** The agent step that made the latest tool call, until its result: the dialog says "Requested at step 3". */
  get pendingStep(): number | undefined {
    return this.pendingCall === undefined ? undefined : this.pendingStepNumber;
  }

  apply(event: ChatEventParams): TimelineUpdate | undefined {
    const data = event.data ?? {};
    switch (event.kind) {
      case 'model_step':
        this.timings.push({
          step: event.step,
          seconds: Number(data.seconds) || 0,
          inputTokens: typeof data.inputTokens === 'number' ? data.inputTokens : undefined,
          outputTokens: typeof data.outputTokens === 'number' ? data.outputTokens : undefined,
        });
        return this.setAction(THINKING);
      case 'tool_call': {
        const { step, action, target } = toolCall(String(data.name), data.args);
        this.pendingCall = this.steps.push(step) - 1;
        this.pendingStepNumber = event.step;
        this.pendingTarget = target;
        this.action = action;
        return { step: { index: this.pendingCall, step }, action };
      }
      case 'tool_result': {
        const index = this.pendingCall;
        this.pendingCall = undefined;
        if (index === undefined) return this.setAction(THINKING);
        const step = this.steps[index];
        // A refused command never ran: its row says "refused", and the agent's error would only repeat it.
        if (step.approval !== 'refused') {
          if (data.ok === false) step.failed = true;
          if (typeof data.output === 'string' && data.output) step.detail = data.output.slice(0, MAX_DETAIL_CHARS);
        }
        this.action = THINKING;
        return { step: { index, step }, action: THINKING };
      }
      case 'invalid_reply':
        return this.addRow({ kind: 'retry', label: 'Retried a malformed reply' }, THINKING);
      case 'context_cut':
        return this.addRow(
          {
            kind: 'context',
            label: `Context shortened to fit (about ${Number(data.limit) || 0} of ${Number(data.tokens) || 0} tokens)`,
          },
          this.action
        );
      case 'answer':
      case 'failure':
        return undefined;
    }
  }

  /** The answer has started streaming. */
  writing(): TimelineUpdate | undefined {
    return this.setAction(WRITING);
  }

  /**
   * The agent asks to run the command of the latest row, and waits: the
   * header says so until the user answers. Nothing changes unless that row
   * is a command still waiting for its result.
   */
  asking(): TimelineUpdate | undefined {
    const index = this.pendingCall;
    if (index === undefined || this.steps[index].kind !== 'command') return undefined;
    this.asked = index;
    return this.setAction(`Waiting for your approval to run ${this.pendingTarget}`);
  }

  /**
   * The user answered the dialog that {@link asking} announced: the row
   * records the answer. A row that already has its result is left as it
   * is: a run stopped while the dialog was open has refused it already.
   */
  answered(approved: boolean): TimelineUpdate | undefined {
    const index = this.asked;
    this.asked = undefined;
    if (index === undefined || index !== this.pendingCall) return undefined;
    const step = this.steps[index];
    step.approval = approved ? 'approved' : 'refused';
    this.action = approved ? `Running ${this.pendingTarget}` : THINKING;
    return { step: { index, step }, action: this.action };
  }

  private setAction(action: string): TimelineUpdate | undefined {
    if (action === this.action) return undefined;
    this.action = action;
    return { action };
  }

  private addRow(step: TimelineStep, action: string): TimelineUpdate {
    const index = this.steps.push(step) - 1;
    this.action = action;
    return { step: { index, step }, action };
  }
}
