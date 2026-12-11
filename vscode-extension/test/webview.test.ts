// SEC-3: the sidebar script renders workspace file names as text, never as HTML.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { renderWebviewHtml } from '../src/lib/html';
import { QueryResult } from '../src/lib/types';
import { formState, XSS_NAME } from './helpers';

const SCRIPT = readFileSync(join(__dirname, '..', '..', 'media', 'webview.js'), 'utf8');

function loadSidebar(history: QueryResult[] = []) {
  const html = renderWebviewHtml({
    cspSource: 'test',
    nonce: 'n',
    scriptUri: 'about:blank',
    styleUri: 'about:blank',
    history,
    form: formState(),
    defaultStrategy: 'constrained',
    defaultModel: 'phi4-mini:3.8b',
  });
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  const posted: unknown[] = [];
  Object.assign(dom.window, {
    acquireVsCodeApi: () => ({ getState: () => undefined, setState: () => undefined, postMessage: (m: unknown) => posted.push(m) }),
  });
  dom.window.eval(SCRIPT);
  return { dom, doc: dom.window.document, posted };
}

test('a file name containing HTML appears as plain text in the @ suggestions', () => {
  const { dom, doc } = loadSidebar();
  const suggestion = `@${XSS_NAME}`;
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'hydrate', suggestions: [suggestion] } }));

  const input = doc.getElementById('context') as HTMLInputElement;
  input.value = '@';
  input.dispatchEvent(new dom.window.Event('input'));

  const dropdown = doc.getElementById('context-dropdown');
  assert.ok(dropdown);
  assert.equal(dropdown.querySelectorAll('img').length, 0, 'no element was created from the name');
  const items = dropdown.querySelectorAll('.dropdown-item');
  assert.equal(items.length, 1);
  assert.equal(items[0].textContent, suggestion);

  items[0].dispatchEvent(new dom.window.MouseEvent('mousedown', { cancelable: true }));
  // The typed `@` stays as its own entry: existing behaviour, a Phase 5 UX fix.
  assert.ok(input.value.endsWith(`${suggestion}, `), input.value);
});

test('non-string suggestions are ignored', () => {
  const { dom, doc } = loadSidebar();
  dom.window.dispatchEvent(
    new dom.window.MessageEvent('message', { data: { command: 'hydrate', suggestions: [{ evil: true }, '@ok.py'] } })
  );
  const input = doc.getElementById('context') as HTMLInputElement;
  input.value = '@';
  input.dispatchEvent(new dom.window.Event('input'));
  const items = [...doc.querySelectorAll('.dropdown-item')].map((el) => el.textContent);
  assert.deepEqual(items, ['@ok.py']);
});

test('submitting posts a runQuery message', () => {
  const { dom, doc, posted } = loadSidebar();
  (doc.getElementById('prompt') as HTMLTextAreaElement).value = 'Hello';
  doc.getElementById('assistant-form')?.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  assert.equal(posted.length, 1);
  const message = posted[0] as { command: string; data: Record<string, unknown> };
  assert.equal(message.command, 'runQuery');
  assert.equal(message.data.strategy, 'constrained');
  assert.equal('backend' in message.data || 'mode' in message.data, false);
});

// Phase 4: the request in progress streams into the sidebar, and Stop asks the extension to stop it.
function live(dom: JSDOM, data: Record<string, unknown>) {
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'live', ...data } }));
}

test('the live view shows the prompt, each step and the streamed answer', () => {
  const { dom, doc } = loadSidebar();
  const section = doc.getElementById('live');
  assert.ok(section?.classList.contains('hidden'), 'hidden until a request starts');
  live(dom, { state: 'start', prompt: 'Summarise README.md' });
  live(dom, { state: 'step', text: 'Step 1: read_file README.md' });
  live(dom, { state: 'text', delta: 'The project ' });
  live(dom, { state: 'text', delta: 'is a local agent.' });
  assert.equal(section?.classList.contains('hidden'), false);
  assert.equal(doc.getElementById('live-prompt')?.textContent, 'Summarise README.md');
  assert.deepEqual([...doc.querySelectorAll('#live-steps li')].map((li) => li.textContent), ['Step 1: read_file README.md']);
  assert.equal(doc.getElementById('live-text')?.textContent, 'The project is a local agent.');
  assert.equal((doc.getElementById('run') as HTMLButtonElement).disabled, true, 'one request at a time');
  live(dom, { state: 'end' });
  assert.ok(section?.classList.contains('hidden'));
  assert.equal((doc.getElementById('run') as HTMLButtonElement).disabled, false);
});

test('streamed text containing HTML stays text', () => {
  const { dom, doc } = loadSidebar();
  live(dom, { state: 'start', prompt: XSS_NAME });
  live(dom, { state: 'step', text: XSS_NAME });
  live(dom, { state: 'text', delta: XSS_NAME });
  assert.equal(doc.querySelectorAll('#live img').length, 0);
  assert.equal(doc.getElementById('live-text')?.textContent, XSS_NAME);
});

test('Stop posts a stop message once', () => {
  const { dom, doc, posted } = loadSidebar();
  live(dom, { state: 'start', prompt: 'x' });
  const stop = doc.getElementById('stop') as HTMLButtonElement;
  stop.click();
  assert.equal(JSON.stringify(posted), JSON.stringify([{ command: 'stop' }]));
  assert.equal(stop.disabled, true);
});

test('the change list posts each action with its id', () => {
  const entry: QueryResult = {
    response: 'Done.',
    cwd: '/w',
    timestamp: 0,
    prompt: 'p',
    model: 'm',
    changeSetId: 'xs1',
    changes: [
      { id: 'xs1-1', path: 'a.py', isNew: false, status: 'pending' },
      { id: 'xs1-2', path: 'b.py', isNew: true, status: 'pending' },
    ],
  };
  const { doc, posted } = loadSidebar([entry]);
  (doc.querySelector('[data-id="xs1-2"][data-action="applyChange"]') as HTMLButtonElement).click();
  (doc.querySelector('[data-action="rejectAll"]') as HTMLButtonElement).click();
  assert.equal(
    JSON.stringify(posted),
    JSON.stringify([
      { command: 'applyChange', id: 'xs1-2' },
      { command: 'rejectAll', setId: 'xs1' },
    ])
  );
});

// PERF-4: answers are added and updated in place, not by rebuilding the page.
function send(dom: JSDOM, data: Record<string, unknown>) {
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data }));
}

test('new answers are added at the top, and replaced in place', () => {
  const { dom, doc } = loadSidebar();
  assert.ok(doc.getElementById('empty'));
  send(dom, { command: 'addEntry', html: '<section class="entry" data-index="0">first</section>' });
  send(dom, { command: 'addEntry', html: '<section class="entry" data-index="1">second</section>' });
  assert.equal(doc.getElementById('empty'), null);
  const texts = () => [...doc.querySelectorAll('.entry')].map((e) => e.textContent);
  assert.deepEqual(texts(), ['second', 'first']);
  send(dom, { command: 'replaceEntry', index: 0, html: '<section class="entry" data-index="0">first, applied</section>' });
  assert.deepEqual(texts(), ['second', 'first, applied']);
  send(dom, { command: 'status', text: 'Ready' });
  assert.equal(doc.getElementById('status-line')?.textContent, 'Ready');
});

test('Clear history and the Copy buttons post their messages', () => {
  const entry: QueryResult = { response: 'r', cwd: '/w', timestamp: 0, prompt: 'p', model: 'm' };
  const { doc, posted } = loadSidebar([entry]);
  (doc.getElementById('clear-history') as HTMLButtonElement).click();
  (doc.querySelector('.entry .copy') as HTMLButtonElement).click();
  assert.equal(JSON.stringify(posted), JSON.stringify([{ command: 'clearHistory' }, { command: 'copy', index: 0 }]));
});
