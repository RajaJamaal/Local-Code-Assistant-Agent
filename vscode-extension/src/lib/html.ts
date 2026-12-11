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

function renderEntry(entry: QueryResult, originalIndex: number, number: number): string {
  const timestamp = new Date(entry.timestamp).toLocaleTimeString();
  const openFileButton = entry.filePath
    ? `<button data-index="${originalIndex}" class="open-file">Open ${escapeHtml(entry.filePath)}</button>`
    : '';
  const usage = entry.usage
    ? `<div class="usage">Tokens - prompt: ${Number(entry.usage.promptTokens) || 'n/a'}, completion: ${Number(entry.usage.completionTokens) || 'n/a'}, total: ${Number(entry.usage.totalTokens) || 'n/a'}</div>`
    : '';
  // History saved by older versions has a single `context` string.
  const legacyContext = (entry as QueryResult & { context?: string }).context;
  const contexts = entry.contexts ? entry.contexts : legacyContext ? [legacyContext] : [];
  const contextBlock = contexts.length ? `<div><em>Contexts:</em> ${escapeHtml(contexts.join(', '))}</div>` : '';
  const temperature = typeof entry.temperature === 'number' ? entry.temperature : 'n/a';
  const steps =
    typeof entry.steps === 'number'
      ? ` | Steps: ${entry.steps}` + (typeof entry.elapsedSeconds === 'number' ? ` in ${entry.elapsedSeconds} s` : '')
      : '';
  return `<section class="entry">
      <header>
        <strong>Response ${number}</strong>
        <span>${escapeHtml(timestamp)}</span>
      </header>
      <div class="meta">Tool calling: ${escapeHtml(String(entry.strategy ?? 'n/a'))} | Model: ${escapeHtml(String(entry.model))} | Temp: ${temperature}${steps}</div>
      <div class="actions">
        <button data-index="${originalIndex}" class="copy">Copy</button>
        ${openFileButton}
      </div>
      <div class="bubble user"><strong>You:</strong> ${escapeHtml(String(entry.prompt))}${contextBlock}</div>
      <div class="bubble assistant"><strong>Assistant:</strong> ${escapeHtml(String(entry.response))}</div>
      ${renderChanges(Array.isArray(entry.changes) ? entry.changes : [], entry.changeSetId)}
      ${usage}
    </section>`;
}

export function renderWebviewHtml(input: WebviewHtmlInput): string {
  const { form, history } = input;
  const entries = history
    .map((entry, index) => renderEntry(entry, index, index + 1))
    .reverse()
    .join('\n');
  const strategy = form.strategy || input.defaultStrategy || 'constrained';
  const model = form.model || input.defaultModel || 'phi4-mini:3.8b';
  const temperature = typeof form.temperature === 'number' ? form.temperature : 0.1;
  const tipsVisible = form.tipsVisible !== false;
  const tips = tipsVisible
    ? `<div class="tips">
      <div>
        <strong>Getting started:</strong>
        <ul>
          <li>Type a prompt and click Run.</li>
          <li>Use @file to add context.</li>
          <li>Select code to send it with your prompt.</li>
        </ul>
      </div>
      <button type="button" id="dismiss-tips">Dismiss</button>
    </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(input.cspSource, input.nonce)}">
  <link rel="stylesheet" href="${escapeHtml(input.styleUri)}">
</head>
<body data-show-history="${form.showHistory ? 'true' : 'false'}" data-tips-visible="${tipsVisible ? 'true' : 'false'}">
  <h2>Local Code Assistant</h2>
  <form id="assistant-form">
    <div class="toolbar">
      <div class="toolbar-buttons">
        <button type="button" id="new-chat">New Chat</button>
        <button type="button" id="toggle-history">History</button>
      </div>
      <div class="history-toggle">
        <span class="status" id="status-line"></span>
      </div>
    </div>
    ${tips}
    <label>
      Prompt
      <textarea id="prompt" rows="3" placeholder="Ask the assistant...">${escapeHtml(form.prompt || '')}</textarea>
    </label>
    <label>
      Context (optional, use @ to reference files/folders)
      <div class="dropdown">
        <input id="context" placeholder="Add system context or file summary..." value="${escapeHtml((form.contexts || []).join(', '))}" />
        <div id="context-dropdown" class="dropdown-list hidden"></div>
      </div>
    </label>
    <div class="controls-row">
      <label>Tool calling
        <select id="strategy">${options(STRATEGIES, strategy)}</select>
      </label>
      <label>Model
        <input id="model" value="${escapeHtml(model)}" />
      </label>
    </div>
    <div class="controls-row">
      <label>Temperature
        <input type="range" id="temperature" min="0" max="1" step="0.05" value="${temperature}" />
      </label>
      <span class="temperature-display" id="temperature-label">${temperature.toFixed(2)}</span>
    </div>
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
    ${entries || '<p>No responses yet. Submit a prompt to begin.</p>'}
  </section>
  <script nonce="${escapeHtml(input.nonce)}" src="${escapeHtml(input.scriptUri)}"></script>
</body>
</html>`;
}
