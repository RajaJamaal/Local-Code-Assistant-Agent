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
import { FormState, QueryResult, STRATEGIES } from './types';

export interface WebviewHtmlInput {
  /** `webview.cspSource`. */
  cspSource: string;
  nonce: string;
  scriptUri: string;
  styleUri: string;
  history: readonly QueryResult[];
  form: FormState;
  defaultStrategy: string;
  defaultModel: string;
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

function options(values: readonly string[], selected: string): string {
  return values
    .map((v) => `<option value="${escapeHtml(v)}"${v === selected ? ' selected' : ''}>${escapeHtml(v)}</option>`)
    .join('');
}

const STATUS_LABELS: Record<ChangeSummary['status'], string> = {
  pending: 'not applied',
  applied: 'applied',
  rejected: 'rejected',
  expired: 'expired: the window was reloaded',
};

function changeButton(action: string, id: string, label: string): string {
  return `<button type="button" class="change-action" data-action="${action}" data-id="${escapeHtml(id)}">${label}</button>`;
}

/** The files an answer proposes to change, each with its status and actions. */
export function renderChanges(changes: readonly ChangeSummary[], setId: string | undefined): string {
  if (!changes.length) return '';
  const pending = changes.some((c) => c.status === 'pending');
  const all =
    pending && setId && changes.length > 1
      ? `<span class="change-all">` +
        `<button type="button" class="change-action" data-action="applyAll" data-set="${escapeHtml(setId)}">Apply all</button>` +
        `<button type="button" class="change-action secondary" data-action="rejectAll" data-set="${escapeHtml(setId)}">Reject all</button>` +
        `</span>`
      : '';
  const rows = changes
    .map((change) => {
      const actions =
        change.status === 'pending'
          ? changeButton('reviewChange', change.id, 'Review') +
            changeButton('applyChange', change.id, 'Apply') +
            changeButton('rejectChange', change.id, 'Reject')
          : change.status === 'applied'
            ? changeButton('openChange', change.id, 'Open')
            : '';
      const kind = change.isNew ? ' <span class="badge">new</span>' : '';
      return `<li class="change ${escapeHtml(change.status)}" data-id="${escapeHtml(change.id)}">
          <span class="change-path">${escapeHtml(change.path)}</span>${kind}
          <span class="change-status">${STATUS_LABELS[change.status] ?? ''}</span>
          <span class="change-actions">${actions}</span>
        </li>`;
    })
    .join('');
  return `<div class="changes"><div class="changes-header"><strong>Proposed changes</strong>${all}</div><ul>${rows}</ul></div>`;
}

/**
 * One answer in the history. `index` is its position in the history, which
 * the Copy and Open buttons send back. The prompt is escaped; the answer is
 * Markdown, rendered without raw HTML (lib/markdown.ts).
 */
export function renderEntry(entry: QueryResult, index: number): string {
  const time = escapeHtml(new Date(entry.timestamp).toLocaleTimeString());
  const openFileButton = entry.filePath
    ? `<button type="button" data-index="${index}" class="open-file secondary">Open ${escapeHtml(entry.filePath)}</button>`
    : '';
  const usage = entry.usage
    ? `${Number(entry.usage.promptTokens) || 0} + ${Number(entry.usage.completionTokens) || 0} tokens`
    : '';
  // History saved by older versions has a single `context` string.
  const legacyContext = (entry as QueryResult & { context?: string }).context;
  const contexts = entry.contexts ? entry.contexts : legacyContext ? [legacyContext] : [];
  const contextBlock = contexts.length
    ? `<div class="contexts">With: ${escapeHtml(contexts.join(', '))}</div>`
    : '';
  const facts = [
    escapeHtml(String(entry.model)),
    entry.strategy ? escapeHtml(String(entry.strategy)) : '',
    typeof entry.temperature === 'number' ? `temperature ${entry.temperature}` : '',
    typeof entry.steps === 'number' ? `${entry.steps} ${entry.steps === 1 ? 'step' : 'steps'}` : '',
    typeof entry.elapsedSeconds === 'number' ? `${entry.elapsedSeconds} s` : '',
    usage,
  ].filter(Boolean);
  return `<section class="entry" data-index="${index}">
      <div class="bubble user">${escapeHtml(String(entry.prompt))}${contextBlock}</div>
      <div class="bubble assistant markdown">${renderMarkdown(String(entry.response ?? ''))}</div>
      ${renderChanges(Array.isArray(entry.changes) ? entry.changes : [], entry.changeSetId)}
      <div class="entry-footer">
        <span class="meta">${time} · ${facts.join(' · ')}</span>
        <span class="actions">
          <button type="button" data-index="${index}" class="copy secondary">Copy</button>
          ${openFileButton}
        </span>
      </div>
    </section>`;
}

const EMPTY_HISTORY = '<p class="empty" id="empty">No answers yet. Ask something above.</p>';

/** Every entry, newest first, or a note that there are none. */
export function renderHistory(history: readonly QueryResult[]): string {
  return (
    history
      .map((entry, index) => renderEntry(entry, index))
      .reverse()
      .join('\n') || EMPTY_HISTORY
  );
}

export function renderWebviewHtml(input: WebviewHtmlInput): string {
  const { form } = input;
  const strategy = form.strategy || input.defaultStrategy || 'constrained';
  const model = form.model || input.defaultModel || 'phi4-mini:3.8b';
  const temperature = typeof form.temperature === 'number' ? form.temperature : 0.1;
  const tipsVisible = form.tipsVisible !== false;
  const tips = tipsVisible
    ? `<div class="tips">
      <ul>
        <li>Ask for a change or a question about this folder, then Run.</li>
        <li>Type <code>@</code> in Context to add a file or folder; anything else there is a note sent with the prompt.</li>
        <li>Selected code in the editor is sent too. Changes wait for your Apply.</li>
      </ul>
      <button type="button" id="dismiss-tips" class="secondary">Dismiss</button>
    </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(input.cspSource, input.nonce)}">
  <link rel="stylesheet" href="${escapeHtml(input.styleUri)}">
</head>
<body data-tips-visible="${tipsVisible ? 'true' : 'false'}">
  <div class="toolbar">
    <span class="status" id="status-line" role="status"></span>
    <button type="button" id="clear-history" class="secondary">Clear history</button>
  </div>
  ${tips}
  <form id="assistant-form">
    <label for="prompt">Prompt</label>
    <textarea id="prompt" rows="3" placeholder="Ask the assistant...">${escapeHtml(form.prompt || '')}</textarea>
    <label for="context">Context <span class="hint">(optional: @ adds a file or folder)</span></label>
    <div class="dropdown">
      <input id="context" placeholder="@src/app.py, or a note" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="context-dropdown" aria-expanded="false" value="${escapeHtml((form.contexts || []).join(', '))}" />
      <div id="context-dropdown" class="dropdown-list hidden" role="listbox"></div>
    </div>
    <details class="settings">
      <summary>Model and settings</summary>
      <div class="controls-row">
        <label>Model
          <span class="model-field">
            <input id="model" list="model-options" autocomplete="off" value="${escapeHtml(model)}" />
            <button type="button" id="choose-model" class="secondary" title="Choose an installed model">Choose…</button>
          </span>
          <datalist id="model-options"></datalist>
        </label>
        <label>Tool calling
          <select id="strategy">${options(STRATEGIES, strategy)}</select>
        </label>
      </div>
      <div class="controls-row">
        <label for="temperature">Temperature</label>
        <input type="range" id="temperature" min="0" max="1" step="0.05" value="${temperature}" />
        <span class="temperature-display" id="temperature-label">${temperature.toFixed(2)}</span>
      </div>
    </details>
    <button type="submit" id="run">Run</button>
  </form>
  <section id="live" class="live hidden" aria-live="polite">
    <div class="live-header">
      <strong>Working...</strong>
      <button type="button" id="stop">Stop</button>
    </div>
    <div class="bubble user" id="live-prompt"></div>
    <ul id="live-steps"></ul>
    <div class="bubble assistant" id="live-text"></div>
  </section>
  <section id="responses">
    ${renderHistory(input.history)}
  </section>
  <script nonce="${escapeHtml(input.nonce)}" src="${escapeHtml(input.scriptUri)}"></script>
</body>
</html>`;
}
