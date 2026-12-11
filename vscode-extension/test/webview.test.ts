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

type Sidebar = ReturnType<typeof loadSidebar>;
type Search = { command: string; query: string; requestId: number };

/** Types into the context field and returns the search the sidebar posts after its short delay. */
async function typeContext({ dom, doc, posted }: Sidebar, value: string): Promise<Search | undefined> {
  const input = doc.getElementById('context') as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new dom.window.Event('input'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  return (posted as Search[]).filter((m) => m.command === 'searchFiles').pop();
}

function answer({ dom }: Sidebar, requestId: number, items: unknown[]) {
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'fileMatches', requestId, items } }));
}

function suggestions(doc: Document): string[] {
  return [...doc.querySelectorAll('#context-dropdown .dropdown-item')].map((el) => el.textContent ?? '');
}

test('typing @ asks the extension to search the workspace', async () => {
  const sidebar = loadSidebar();
  const search = await typeContext(sidebar, 'a note, @ext');
  assert.ok(search);
  assert.equal(search.query, 'ext');
  assert.ok(Number.isInteger(search.requestId));
  sidebar.posted.length = 0;
  assert.equal(await typeContext(sidebar, 'just a note'), undefined, 'no search without @');
});

test('a file name containing HTML appears as plain text in the @ suggestions', async () => {
  const sidebar = loadSidebar();
  const { doc } = sidebar;
  const search = await typeContext(sidebar, '@x');
  assert.ok(search);
  answer(sidebar, search.requestId, [{ path: XSS_NAME, positions: [0, 1] }]);

  const dropdown = doc.getElementById('context-dropdown');
  assert.ok(dropdown);
  assert.equal(dropdown.querySelectorAll('img').length, 0, 'no element was created from the name');
  assert.deepEqual(suggestions(doc), [`@${XSS_NAME}`]);
  assert.equal(dropdown.querySelectorAll('mark').length, 1, 'matched characters are highlighted');

  dropdown.querySelector('.dropdown-item')?.dispatchEvent(new sidebar.dom.window.MouseEvent('mousedown', { cancelable: true }));
  const input = doc.getElementById('context') as HTMLInputElement;
  assert.equal(input.value, `@${XSS_NAME}, `, 'the typed @x is replaced by the choice');
});

test('malformed matches are ignored, and only the latest search is shown', async () => {
  const sidebar = loadSidebar();
  const first = await typeContext(sidebar, '@o');
  const second = await typeContext(sidebar, '@ok');
  assert.ok(first && second && second.requestId > first.requestId);
  answer(sidebar, first.requestId, [{ path: 'stale.py' }]);
  assert.deepEqual(suggestions(sidebar.doc), []);
  answer(sidebar, second.requestId, [{ evil: true }, { path: 'ok.py', positions: ['0', 1.5] }]);
  assert.deepEqual(suggestions(sidebar.doc), ['@ok.py']);
});

test('arrow keys and Enter pick a suggestion without submitting', async () => {
  const sidebar = loadSidebar();
  const { dom, doc, posted } = sidebar;
  const search = await typeContext(sidebar, 'keep me, @src');
  assert.ok(search);
  answer(sidebar, search.requestId, [{ path: 'src/' }, { path: 'src/app.py' }]);
  const input = doc.getElementById('context') as HTMLInputElement;
  const key = (k: string) => input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, cancelable: true }));

  assert.equal(input.getAttribute('aria-expanded'), 'true');
  key('ArrowDown');
  assert.equal(input.getAttribute('aria-activedescendant'), 'suggestion-1');
  posted.length = 0;
  assert.equal(key('Enter'), false, 'Enter is taken by the dropdown');
  assert.equal(input.value, 'keep me, @src/app.py, ');
  assert.equal(posted.filter((m) => (m as Search).command === 'runQuery').length, 0);
  assert.equal(input.getAttribute('aria-expanded'), 'false');

  const again = await typeContext(sidebar, '@s');
  assert.ok(again);
  answer(sidebar, again.requestId, [{ path: 'src/' }]);
  key('Escape');
  assert.deepEqual(suggestions(doc), []);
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

test('the model field offers installed models and keeps the extension in step', () => {
  const { dom, doc, posted } = loadSidebar();
  const send = (data: unknown) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data }));
  send({ command: 'models', names: ['phi4-mini:3.8b', XSS_NAME, 42] });
  const options = [...doc.querySelectorAll('#model-options option')].map((o) => (o as HTMLOptionElement).value);
  assert.deepEqual(options, ['phi4-mini:3.8b', XSS_NAME], 'names become option values, never HTML');
  assert.equal(doc.querySelectorAll('#model-options img').length, 0);

  const model = doc.getElementById('model') as HTMLInputElement;
  const prompt = doc.getElementById('prompt') as HTMLTextAreaElement;
  prompt.value = 'half-typed question';
  send({ command: 'model', model: 'qwen2.5-coder:3b' });
  assert.equal(model.value, 'qwen2.5-coder:3b');
  assert.equal(prompt.value, 'half-typed question', 'a model chosen in the picker leaves the prompt alone');

  model.value = 'llama3.2';
  model.dispatchEvent(new dom.window.Event('change'));
  doc.getElementById('choose-model')?.dispatchEvent(new dom.window.MouseEvent('click'));
  assert.deepEqual(JSON.parse(JSON.stringify(posted.slice(-2))), [{ command: 'setModel', model: 'llama3.2' }, { command: 'selectModel' }]);
});
