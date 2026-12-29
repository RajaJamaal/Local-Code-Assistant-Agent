/**
 * The sidebar's HTML (audit SEC-3).
 *
 * Every value is escaped, the script and styles are files loaded from the
 * extension, and the Content Security Policy allows only those files and the
 * one script carrying this render's nonce: no inline script, no inline event
 * handlers, no inline styles.
 */

import { randomBytes } from 'crypto';
import { ChangeSummary } from './changes';
import { renderMarkdown } from './markdown';
import { classifyFailure, Outcome, outcomeButtons, outcomeHint, outcomeTitle } from './outcome';
import { FIRST_ACTION, TimelineStep } from './timeline';
import { FormState, isMode, Mode, QueryResult, SendWith } from './types';

export interface WebviewHtmlInput {
  /** `webview.cspSource`. */
  cspSource: string;
  nonce: string;
  scriptUri: string;
  styleUri: string;
  history: readonly QueryResult[];
  /** Whether Undo apply can restore something in a change set; see {@link CanUndo}. */
  canUndo?: CanUndo;
  form: FormState;
  /** The model the label under the composer shows when the form has none. */
  defaultModel: string;
  /** Which key sends the prompt; Enter when not given (ADR-0028). */
  sendWith?: SendWith;
}

/** The composer's placeholder: the transcript looks like a chat, but no request sees an earlier one (UX-8). */
export const PROMPT_PLACEHOLDER = 'Ask about this folder. Each request starts fresh: type @ to add the files it needs.';

/** The prompt's keys, for screen readers and the Run button's tooltip (ADR-0028). */
export const KEY_HINTS: Record<SendWith, string> = {
  enter: 'Enter sends the request, and Shift+Enter starts a new line.',
  ctrlEnter: 'Ctrl+Enter (Cmd+Enter on macOS) sends the request, and Enter starts a new line.',
};

/** The rest of the prompt's description: how to add a file, and to bring back a request. */
export const PROMPT_HELP = 'Type @ to add a file or folder. In an empty prompt, Up brings back an earlier request.';

/** What the empty transcript offers; a click puts one in the composer, unsent (UX-9). */
export const EXAMPLE_PROMPTS = [
  'List the files in this folder and say what each one is for',
  'Read README.md and summarise it in two sentences',
  "Create a file hello.py that prints 'Hello, world!'",
] as const;

/** What each mode lets a request do, beside the toggle (ADR-0024). */
export const MODE_HINTS: Record<Mode, string> = {
  ask: 'Reads and answers. Changes nothing.',
  edit: 'Can propose changes for you to review.',
};

/** Under an answer given in Ask mode, so that a question that wanted a change is not left there. */
export const ASK_NOTE = 'Ask mode: nothing was changed. To make changes, switch to Edit and run again.';

/**
 * Ask or Edit, as a pair of radio buttons styled as one control: arrow keys move between
 * them, and the hint beside them says what the chosen mode does.
 */
function renderModeToggle(mode: Mode): string {
  const option = (value: Mode, label: string) =>
    `<input type="radio" name="mode" id="mode-${value}" value="${value}"${value === mode ? ' checked' : ''}>` +
    `<label for="mode-${value}">${label}</label>`;
  return `<div class="mode-row">
      <fieldset class="mode-toggle" aria-describedby="mode-hint">
        <legend class="visually-hidden">Mode</legend>
        ${option('ask', 'Ask')}${option('edit', 'Edit')}
      </fieldset>
      <span class="mode-hint" id="mode-hint" data-ask="${escapeHtml(MODE_HINTS.ask)}" data-edit="${escapeHtml(MODE_HINTS.edit)}">${escapeHtml(MODE_HINTS[mode])}</span>
    </div>`;
}

/** A fresh nonce for each render. */
export function createNonce(): string {
  return randomBytes(16).toString('base64');
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function contentSecurityPolicy(cspSource: string, nonce: string): string {
  return [
    "default-src 'none'",
    `img-src ${cspSource}`,
    `style-src ${cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
}

const STATUS_LABELS: Record<ChangeSummary['status'], string> = {
  pending: 'not applied',
  applied: 'applied',
  rejected: 'rejected',
  expired: 'expired: the window was reloaded',
};

/**
 * A row action, styled as secondary: the card's one primary button is in its header.
 * Its accessible name carries the file, so a list of them is not ten "Apply" buttons (UX-4).
 */
function changeButton(action: string, id: string, label: string, path: string): string {
  return (
    `<button type="button" class="change-action secondary" data-action="${action}" data-id="${escapeHtml(id)}"` +
    ` aria-label="${escapeHtml(`${label} ${path}`)}">${label}</button>`
  );
}

/** A button for the whole set: Apply all, Reject all. */
function setButton(action: string, setId: string, label: string, name: string, primary: boolean): string {
  return (
    `<button type="button" class="change-action${primary ? '' : ' secondary'}" data-action="${action}"` +
    ` data-set="${escapeHtml(setId)}" aria-label="${escapeHtml(name)}">${escapeHtml(label)}</button>`
  );
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Lines added and removed, as `+3 −1`; a screen reader hears "3 lines added, 1 removed".
 * Empty for history saved before the counts existed.
 */
function renderStat(added: number | undefined, removed: number | undefined): string {
  if (typeof added !== 'number' || typeof removed !== 'number') return '';
  return (
    `<span class="change-stat"><span aria-hidden="true"><span class="added">+${added}</span> ` +
    `<span class="removed">−${removed}</span></span>` +
    `<span class="visually-hidden">${plural(added, 'line')} added, ${removed} removed</span></span>`
  );
}

/** A path as its file name, with the folder after it in a quieter colour, as VS Code lists files. */
function renderPath(path: string): string {
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  const folder = slash > 0 ? ` <span class="change-folder">${escapeHtml(path.slice(0, slash))}</span>` : '';
  return `<span class="change-path" title="${escapeHtml(path)}"><span class="change-name">${escapeHtml(name)}</span>${folder}</span>`;
}

export interface ChangeCardOptions {
  /**
   * Problems the changes leave in Python code (ADR-0014). They are shown while a change
   * waits for review, and the primary button then says "anyway".
   */
  problems?: readonly string[];
  /** Offers Undo apply: the extension still holds what the set's applied changes replaced. */
  canUndo?: boolean;
}

/**
 * Whether Undo apply can restore something in a change set. Only the extension knows: it
 * holds the content each applied change replaced, for the sets it still keeps.
 */
export type CanUndo = (setId: string) => boolean;

/**
 * The change set an answer proposes, reviewed as a whole (UX-5): a header with the files'
 * count, the lines added and removed, and one primary button for the whole set; the
 * problems the changes leave; then a row per file with its status and secondary actions.
 * A single file waiting for review is applied or rejected from the header, so its row
 * offers only Review.
 */
export function renderChanges(
  changes: readonly ChangeSummary[],
  setId: string | undefined,
  options: ChangeCardOptions = {}
): string {
  if (!changes.length) return '';
  const waiting = changes.filter((c) => c.status === 'pending');
  const problems = waiting.length ? (options.problems ?? []).filter((p) => typeof p === 'string') : [];

  let all = '';
  const undo =
    options.canUndo && setId
      ? setButton('undoApply', setId, 'Undo apply', `Undo apply: restore the files as they were before`, false)
      : '';
  if (waiting.length && setId) {
    const many = waiting.length > 1;
    const anyway = problems.length ? ' anyway' : '';
    const apply = `${many ? 'Apply all' : 'Apply'}${anyway}`;
    const reject = many ? 'Reject all' : 'Reject';
    const names = many ? `${waiting.length} changes` : waiting[0].path;
    all =
      `<span class="change-all">` +
      setButton('applyAll', setId, apply, `${apply}: ${names}`, true) +
      setButton('rejectAll', setId, reject, `${reject}: ${names}`, false) +
      undo +
      `</span>`;
  } else if (undo) {
    all = `<span class="change-all">${undo}</span>`;
  }

  const counted = changes.every((c) => typeof c.added === 'number' && typeof c.removed === 'number');
  const total = (key: 'added' | 'removed') => changes.reduce((sum, c) => sum + (c[key] ?? 0), 0);
  const totals =
    `<span class="change-totals">${plural(changes.length, 'file')}` +
    `${counted ? ` · ${renderStat(total('added'), total('removed'))}` : ''}</span>`;

  const warning = problems.length
    ? `<div class="change-problems" role="note"><strong>` +
      `<span aria-hidden="true">⚠ </span>${plural(problems.length, 'problem')} ` +
      `${problems.length === 1 ? 'remains' : 'remain'} in the changed code</strong>` +
      `<ul>${problems.map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul></div>`
    : '';

  const rows = changes
    .map((change) => {
      let actions = '';
      if (change.status === 'pending') {
        actions = changeButton('reviewChange', change.id, 'Review', change.path);
        if (waiting.length > 1) {
          actions +=
            changeButton('applyChange', change.id, 'Apply', change.path) +
            changeButton('rejectChange', change.id, 'Reject', change.path);
        }
      } else if (change.status === 'applied') {
        actions = changeButton('openChange', change.id, 'Open', change.path);
      }
      const kind = change.isNew ? ' <span class="badge">new</span>' : '';
      return `<li class="change ${escapeHtml(change.status)}" data-id="${escapeHtml(change.id)}">
          ${renderPath(change.path)}${kind}
          ${renderStat(change.added, change.removed)}
          <span class="change-status">${STATUS_LABELS[change.status] ?? ''}</span>
          <span class="change-actions">${actions}</span>
        </li>`;
    })
    .join('');
  return `<div class="changes"><div class="changes-header"><span class="changes-title"><strong>Proposed changes</strong> ${totals}</span>${all}</div>${warning}<ul>${rows}</ul></div>`;
}

/** A duration as the sidebar shows it: "4.2 s", "42 s", "1:04". */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 10) return `${Math.round(seconds * 10) / 10} s`;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

const STEP_KINDS = new Set(['list', 'read', 'edit', 'write', 'command', 'tool', 'retry', 'context']);

/** The user's answer to a command, as its row shows it; anything else saved in history shows nothing. */
function approvalOf(step: TimelineStep): 'approved' | 'refused' | undefined {
  return step.approval === 'approved' || step.approval === 'refused' ? step.approval : undefined;
}

/**
 * The run's actions, one row each; a row with output expands to show it (UX-2).
 * A command's row says whether the user approved it, and shows what it
 * printed without a click (UX-15, ADR-0026).
 */
export function renderTimeline(steps: readonly TimelineStep[]): string {
  const rows = steps
    .filter((step) => step && typeof step.label === 'string')
    .map((step) => {
      const kind = STEP_KINDS.has(step.kind) ? step.kind : 'tool';
      const failed = step.failed ? ' failed' : '';
      const approval = approvalOf(step);
      const answer = approval ? ` <span class="step-${approval}">${approval}</span>` : '';
      const mark = step.failed ? ' <span class="step-failed">failed</span>' : '';
      const label = `<span class="step-label">${escapeHtml(step.label)}</span>${answer}${mark}`;
      const open = kind === 'command' ? ' open' : '';
      const body =
        typeof step.detail === 'string' && step.detail
          ? `<details${open}><summary>${label}</summary><pre class="step-detail">${escapeHtml(step.detail)}</pre></details>`
          : label;
      return `<li class="step step-${kind}${failed}">${body}</li>`;
    })
    .join('');
  return `<ul class="timeline" role="list">${rows}</ul>`;
}

/** The card that ends a failed or stopped run: what happened and the next step (UX-1). */
function renderOutcome(entry: QueryResult, index: number, outcome: Outcome): string {
  const error = String(entry.error ?? '');
  const kind = outcome === 'stopped' ? 'stopped' : entry.failure ?? classifyFailure(error);
  const title = outcomeTitle(outcome, typeof entry.steps === 'number' ? entry.steps : 0);
  const hint = outcome === 'failed' ? outcomeHint(kind) : undefined;
  const buttons = outcomeButtons(kind)
    .map(
      (button, i) =>
        `<button type="button" class="outcome-action${i ? ' secondary' : ''}" data-action="${button.action}"` +
        ` data-index="${index}">${escapeHtml(button.label)}</button>`
    )
    .join('');
  return `<div class="outcome outcome-${outcome}">
        <strong class="outcome-title">${escapeHtml(title)}</strong>
        ${outcome === 'failed' && error ? `<div class="outcome-error markdown">${renderMarkdown(error)}</div>` : ''}
        ${hint ? `<p class="outcome-hint">${escapeHtml(hint)}</p>` : ''}
        <div class="outcome-actions">${buttons}</div>
      </div>`;
}

/** The facts behind a run, out of the way until asked for: model, settings, tokens, model calls. */
function renderDetails(entry: QueryResult): string {
  const facts: [string, string][] = [['Model', String(entry.model)]];
  // History saved before 0.2 has a `mode` of its own, such as "agent": only Ask and Edit show.
  if (isMode(entry.mode)) facts.push(['Mode', entry.mode === 'ask' ? 'Ask' : 'Edit']);
  if (entry.strategy) facts.push(['Tool calling', String(entry.strategy)]);
  if (typeof entry.temperature === 'number') facts.push(['Temperature', String(entry.temperature)]);
  if (entry.usage) {
    facts.push(['Tokens', `${Number(entry.usage.promptTokens) || 0} read, ${Number(entry.usage.completionTokens) || 0} written`]);
  }
  const timings = Array.isArray(entry.timings) ? entry.timings : [];
  if (timings.length) {
    const calls = timings.map((t) => (t.step === 0 ? `request ${formatDuration(Number(t.seconds))}` : formatDuration(Number(t.seconds))));
    facts.push(['Model calls', calls.join(', ')]);
  }
  const rows = facts.map(([name, value]) => `<dt>${name}</dt><dd>${escapeHtml(value)}</dd>`).join('');
  return `<details class="run-details"><summary>Details</summary><dl>${rows}</dl></details>`;
}

/** The summary of a run's collapsed actions, which names the commands it ran or refused: "4 actions, 1 command run". */
export function actionsSummary(steps: readonly TimelineStep[]): string {
  const count = `${steps.length} ${steps.length === 1 ? 'action' : 'actions'}`;
  const commands = (n: number) => `${n} ${n === 1 ? 'command' : 'commands'}`;
  const run = steps.filter((step) => step && approvalOf(step) === 'approved').length;
  const refused = steps.filter((step) => step && approvalOf(step) === 'refused').length;
  if (run && refused) return `${count}, ${commands(run)} run, ${refused} refused`;
  if (run) return `${count}, ${commands(run)} run`;
  if (refused) return `${count}, ${commands(refused)} refused`;
  return count;
}

function shortened(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * One run in the history: the prompt, its actions (collapsed), then the answer
 * or a card that says why it failed or stopped (ADR-0016). `index` is its
 * position in the history, which its buttons send back. The prompt is escaped;
 * the answer and the error are Markdown, rendered without raw HTML (lib/markdown.ts).
 */
export function renderEntry(entry: QueryResult, index: number, canUndo: CanUndo = () => false): string {
  const outcome: Outcome = entry.outcome === 'failed' || entry.outcome === 'stopped' ? entry.outcome : 'answered';
  const time = escapeHtml(new Date(entry.timestamp).toLocaleTimeString());
  const prompt = String(entry.prompt);
  const openFileButton = entry.filePath
    ? `<button type="button" data-index="${index}" class="open-file secondary">Open ${escapeHtml(entry.filePath)}</button>`
    : '';
  const copyButton =
    outcome === 'answered'
      ? `<button type="button" data-index="${index}" class="copy secondary" aria-label="Copy the answer">Copy</button>`
      : '';
  // History saved by older versions has a single `context` string.
  const legacyContext = (entry as QueryResult & { context?: string }).context;
  const contexts = entry.contexts ? entry.contexts : legacyContext ? [legacyContext] : [];
  // What the request was sent with: its chips, and the selection's name (ADR-0028).
  const sentWith = typeof entry.selection === 'string' && entry.selection ? [...contexts, entry.selection] : contexts;
  const contextBlock = sentWith.length
    ? `<div class="contexts">With: ${escapeHtml(sentWith.join(', '))}</div>`
    : '';
  // Up in an empty prompt brings back the prompt and its chips (ADR-0028).
  const recall = `data-prompt="${escapeHtml(prompt)}" data-contexts="${escapeHtml(JSON.stringify(contexts))}"`;
  const duration = typeof entry.elapsedSeconds === 'number' ? formatDuration(entry.elapsedSeconds) : '';
  const steps = Array.isArray(entry.timeline) ? entry.timeline : [];
  const timeline = steps.length
    ? `<details class="run-steps"><summary>${escapeHtml(actionsSummary(steps))}</summary>${renderTimeline(steps)}</details>`
    : '';
  const askNote = outcome === 'answered' && entry.mode === 'ask' ? `<p class="mode-note">${escapeHtml(ASK_NOTE)}</p>` : '';
  const body =
    outcome === 'answered'
      ? `<p class="speaker">Answer</p><div class="bubble assistant markdown">${renderMarkdown(String(entry.response ?? ''))}</div>${askNote}`
      : renderOutcome(entry, index, outcome);
  const facts = [
    time,
    duration,
    typeof entry.steps === 'number' && entry.steps > 0 ? `${entry.steps} ${entry.steps === 1 ? 'step' : 'steps'}` : '',
  ].filter(Boolean);
  return `<section class="entry ${outcome}" data-index="${index}" ${recall} role="article" aria-label="${escapeHtml(`Request: ${shortened(prompt, 80)}`)}">
      <p class="speaker">Request</p>
      <div class="bubble user">${escapeHtml(prompt)}${contextBlock}</div>
      ${timeline}
      ${body}
      ${renderChanges(Array.isArray(entry.changes) ? entry.changes : [], entry.changeSetId, {
        problems: Array.isArray(entry.problems) ? entry.problems : [],
        canUndo: typeof entry.changeSetId === 'string' && canUndo(entry.changeSetId),
      })}
      <div class="entry-footer">
        <span class="meta">${facts.join(' · ')}</span>
        <span class="actions">
          ${copyButton}
          ${openFileButton}
        </span>
      </div>
      ${renderDetails(entry)}
    </section>`;
}

/** The transcript before the first request: what the assistant does, and three requests to start from. */
function renderEmpty(): string {
  const examples = EXAMPLE_PROMPTS.map((prompt) => `<li><button type="button" class="example secondary">${escapeHtml(prompt)}</button></li>`).join('');
  return `<div class="empty" id="empty">
      <p>Ask about the code in this folder, or ask for a change. A change waits until you review it and choose Apply.</p>
      <p>Try one of these:</p>
      <ul class="examples">${examples}</ul>
    </div>`;
}

/** Every entry, oldest first, as a transcript reads (UX-9); or, with none, the empty state. */
export function renderHistory(history: readonly QueryResult[], canUndo: CanUndo = () => false): string {
  return history.map((entry, index) => renderEntry(entry, index, canUndo)).join('\n') || renderEmpty();
}

/**
 * The sidebar (UX-9): the transcript, oldest first, with the request in
 * progress as its last entry, and the composer pinned below it. The model is a
 * label that opens VS Code's picker of installed models; tool calling and the
 * temperature are settings (ADR-0027). Clear history is in the view's title
 * bar, with Stop while a request runs.
 *
 * The composer's chips, the files and the selection sent with the request,
 * are drawn by the script from its state (ADR-0028); `@` in the prompt opens
 * the file list above it.
 */
export function renderWebviewHtml(input: WebviewHtmlInput): string {
  const { form } = input;
  const model = form.model || input.defaultModel || 'qwen3:4b';
  const mode: Mode = form.mode === 'ask' ? 'ask' : 'edit';
  const sendWith: SendWith = input.sendWith === 'ctrlEnter' ? 'ctrlEnter' : 'enter';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(input.cspSource, input.nonce)}">
  <link rel="stylesheet" href="${escapeHtml(input.styleUri)}">
</head>
<body>
  <main id="transcript" class="transcript" aria-label="Requests and answers">
    <section id="responses">
    ${renderHistory(input.history, input.canUndo)}
    </section>
    <section id="live" class="live hidden" aria-label="Request in progress">
      <div class="live-header">
        <span class="live-status"><span class="pulse" aria-hidden="true"></span><strong>Working</strong>
          · <span id="live-clock">0:00</span> · <span id="live-action">${FIRST_ACTION}</span></span>
        <button type="button" id="stop" class="secondary" aria-label="Stop the request">Stop</button>
      </div>
      <p class="speaker">Request</p>
      <div class="bubble user" id="live-prompt"></div>
      <ul id="live-steps" class="timeline" role="list"></ul>
      <div class="bubble assistant" id="live-text"></div>
    </section>
  </main>
  <div id="announcer" class="visually-hidden" role="status"></div>
  <form id="assistant-form" class="composer" data-send-with="${sendWith}">
    <ul id="chips" class="chips hidden" aria-label="Sent with the request"></ul>
    <div class="prompt-box">
      <label for="prompt" class="visually-hidden">Prompt</label>
      <textarea id="prompt" rows="2" placeholder="${escapeHtml(PROMPT_PLACEHOLDER)}" autocomplete="off" aria-autocomplete="list" aria-controls="context-dropdown" aria-describedby="prompt-keys">${escapeHtml(form.prompt || '')}</textarea>
      <div id="context-dropdown" class="dropdown-list hidden" role="listbox" aria-label="Files and folders"></div>
    </div>
    <p id="prompt-keys" class="visually-hidden" data-enter="${escapeHtml(KEY_HINTS.enter)}" data-ctrl-enter="${escapeHtml(KEY_HINTS.ctrlEnter)}" data-help="${escapeHtml(PROMPT_HELP)}">${escapeHtml(`${KEY_HINTS[sendWith]} ${PROMPT_HELP}`)}</p>
    ${renderModeToggle(mode)}
    <div class="composer-actions">
      <button type="button" id="add-file" class="add-file secondary" title="Add a file or folder" aria-label="Add a file or folder">@</button>
      <button type="button" id="model-button" class="model-button secondary" title="Choose an installed model" aria-label="${escapeHtml(`Model: ${model}. Choose an installed model`)}">${escapeHtml(model)}</button>
      <button type="submit" id="run" title="${escapeHtml(KEY_HINTS[sendWith])}">Run</button>
    </div>
  </form>
  <script nonce="${escapeHtml(input.nonce)}" src="${escapeHtml(input.scriptUri)}"></script>
</body>
</html>`;
}
