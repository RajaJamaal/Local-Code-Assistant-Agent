// SEC-3: the sidebar script renders workspace file names as text, never as HTML.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { JSDOM } from 'jsdom';
import { MODE_HINTS, renderWebviewHtml } from '../src/lib/html';
import { FormState, QueryResult } from '../src/lib/types';
import { formState, XSS_NAME } from './helpers';

const SCRIPT = readFileSync(join(__dirname, '..', '..', 'media', 'webview.js'), 'utf8');

// Each sidebar is closed after its test, so the run clock's timer does not keep Node alive.
const opened: JSDOM[] = [];
afterEach(() => {
  for (const dom of opened.splice(0)) dom.window.close();
});

function loadSidebar(
  history: QueryResult[] = [],
  canUndo?: (setId: string) => boolean,
  form: Partial<FormState> = {},
  beforeScript?: (window: JSDOM['window']) => void,
) {
  const html = renderWebviewHtml({
    cspSource: 'test',
    nonce: 'n',
    scriptUri: 'about:blank',
    styleUri: 'about:blank',
    history,
    canUndo,
    form: formState(form),
    defaultModel: 'phi4-mini:3.8b',
  });
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  opened.push(dom);
  const posted: unknown[] = [];
  Object.assign(dom.window, {
    acquireVsCodeApi: () => ({ getState: () => undefined, setState: () => undefined, postMessage: (m: unknown) => posted.push(m) }),
  });
  beforeScript?.(dom.window);
  dom.window.eval(SCRIPT);
  return { dom, doc: dom.window.document, posted };
}

type Sidebar = ReturnType<typeof loadSidebar>;
type Search = { command: string; query: string; requestId: number };

/** Types into the prompt, caret at the end, and returns the search the sidebar posts after its short delay. */
async function typePrompt({ dom, doc, posted }: Sidebar, value: string): Promise<Search | undefined> {
  const prompt = doc.getElementById('prompt') as HTMLTextAreaElement;
  prompt.value = value;
  prompt.selectionStart = prompt.selectionEnd = value.length;
  prompt.dispatchEvent(new dom.window.Event('input'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  return (posted as Search[]).filter((m) => m.command === 'searchFiles').pop();
}

function answer({ dom }: Sidebar, requestId: number, items: unknown[]) {
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'fileMatches', requestId, items } }));
}

function suggestions(doc: Document): string[] {
  return [...doc.querySelectorAll('#context-dropdown .dropdown-item')].map((el) => el.textContent ?? '');
}

/** The chips' names, as shown. */
function chips(doc: Document): string[] {
  return [...doc.querySelectorAll('#chips .chip')].map((el) => (el.querySelector('.chip-label') ?? el).textContent ?? '');
}

/** Presses a key in the prompt; returns false when the sidebar took it (preventDefault). */
function press({ dom, doc }: Sidebar, key: string, init: KeyboardEventInit = {}): boolean {
  const prompt = doc.getElementById('prompt') as HTMLTextAreaElement;
  return prompt.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...init }));
}

const runQueries = (posted: unknown[]) => posted.filter((m) => (m as Search).command === 'runQuery') as { data: Record<string, unknown> }[];

// ADR-0028: `@` in the prompt opens the file list; a choice becomes a chip.
test('typing @ in the prompt asks the extension to search the workspace', async () => {
  const sidebar = loadSidebar();
  const search = await typePrompt(sidebar, 'Explain @ext');
  assert.ok(search);
  assert.equal(search.query, 'ext');
  assert.ok(Number.isInteger(search.requestId));
  sidebar.posted.length = 0;
  assert.equal(await typePrompt(sidebar, 'just a question'), undefined, 'no search without @');
  assert.equal(await typePrompt(sidebar, 'mail me@example.com'), undefined, 'an @ inside a word is not a mention');
});

test('a file name containing HTML appears as plain text in the @ suggestions and on its chip', async () => {
  const sidebar = loadSidebar();
  const { doc } = sidebar;
  const search = await typePrompt(sidebar, '@x');
  assert.ok(search);
  answer(sidebar, search.requestId, [{ path: XSS_NAME, positions: [0, 1] }]);

  const dropdown = doc.getElementById('context-dropdown');
  assert.ok(dropdown);
  assert.equal(dropdown.querySelectorAll('img').length, 0, 'no element was created from the name');
  assert.deepEqual(suggestions(doc), [`@${XSS_NAME}`]);
  assert.equal(dropdown.querySelectorAll('mark').length, 1, 'matched characters are highlighted');

  dropdown.querySelector('.dropdown-item')?.dispatchEvent(new sidebar.dom.window.MouseEvent('mousedown', { cancelable: true }));
  assert.equal((doc.getElementById('prompt') as HTMLTextAreaElement).value, '', 'the typed @x leaves the prompt');
  assert.deepEqual(chips(doc), [`@${XSS_NAME}`], 'and becomes a chip');
  assert.equal(doc.querySelectorAll('#chips img').length, 0);
});

test('malformed matches are ignored, and only the latest search is shown', async () => {
  const sidebar = loadSidebar();
  const first = await typePrompt(sidebar, '@o');
  const second = await typePrompt(sidebar, '@ok');
  assert.ok(first && second && second.requestId > first.requestId);
  answer(sidebar, first.requestId, [{ path: 'stale.py' }]);
  assert.deepEqual(suggestions(sidebar.doc), []);
  answer(sidebar, second.requestId, [{ evil: true }, { path: 'ok.py', positions: ['0', 1.5] }]);
  assert.deepEqual(suggestions(sidebar.doc), ['@ok.py']);
});

test('arrow keys and Enter pick a suggestion without sending, and Escape only closes the list', async () => {
  const sidebar = loadSidebar();
  const { doc, posted } = sidebar;
  const search = await typePrompt(sidebar, 'Explain @src and more');
  assert.equal(search, undefined, 'the mention must end at the caret');
  const caretSearch = await typePrompt(sidebar, 'Explain @src');
  assert.ok(caretSearch);
  answer(sidebar, caretSearch.requestId, [{ path: 'src/' }, { path: 'src/app.py' }]);
  const prompt = doc.getElementById('prompt') as HTMLTextAreaElement;

  press(sidebar, 'ArrowDown');
  assert.equal(prompt.getAttribute('aria-activedescendant'), 'suggestion-1');
  posted.length = 0;
  assert.equal(press(sidebar, 'Enter'), false, 'Enter is taken by the list');
  assert.equal(prompt.value, 'Explain ');
  assert.deepEqual(chips(doc), ['@src/app.py']);
  assert.equal(runQueries(posted).length, 0);
  assert.equal(prompt.hasAttribute('aria-activedescendant'), false);

  const again = await typePrompt(sidebar, 'Explain @s');
  assert.ok(again);
  answer(sidebar, again.requestId, [{ path: 'src/' }]);
  send(sidebar.dom, { command: 'live', state: 'start', prompt: 'p', startedAt: 0 });
  posted.length = 0;
  assert.equal(press(sidebar, 'Escape'), false);
  assert.deepEqual(suggestions(doc), []);
  assert.deepEqual(posted, [], 'Escape in the list does not stop the request');
});

test('submitting posts the prompt, the chips, the mode, and whether the selection goes', () => {
  const sidebar = loadSidebar();
  const { dom, doc, posted } = sidebar;
  send(dom, { command: 'addContexts', contexts: ['@a.py', '@a.py', 7] });
  (doc.getElementById('prompt') as HTMLTextAreaElement).value = 'Hello';
  doc.getElementById('assistant-form')?.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  const [message] = runQueries(posted);
  assert.deepEqual(Object.keys(message.data).sort(), ['contexts', 'mode', 'prompt', 'selection'], 'no model, tool calling or temperature (ADR-0027)');
  assert.deepEqual(JSON.parse(JSON.stringify(message.data)), { prompt: 'Hello', contexts: ['@a.py'], mode: 'edit', selection: false });

  send(dom, { command: 'selection', attached: 'a.py#2-4', available: 'a.py#2-4' });
  assert.deepEqual(chips(doc), ['@a.py', 'a.py#2-4']);
  assert.equal(doc.getElementById('add-selection'), null, 'the selection added is not offered again');
  press(sidebar, 'Enter');
  assert.equal(runQueries(posted)[1].data.selection, true);
});

test('Enter sends and Shift+Enter does not; with ctrlEnter, only Ctrl+Enter or Cmd+Enter sends', () => {
  const sidebar = loadSidebar();
  const { dom, doc, posted } = sidebar;
  (doc.getElementById('prompt') as HTMLTextAreaElement).value = 'Hello';
  assert.equal(press(sidebar, 'Enter', { shiftKey: true }), true, 'Shift+Enter starts a new line');
  assert.equal(press(sidebar, 'Enter', { isComposing: true }), true, 'an input method keeps its Enter');
  assert.equal(runQueries(posted).length, 0);
  assert.equal(press(sidebar, 'Enter'), false);
  assert.equal(runQueries(posted).length, 1);

  send(dom, { command: 'sendWith', value: 'ctrlEnter' });
  assert.match(doc.getElementById('prompt-keys')?.textContent ?? '', /^Ctrl\+Enter \(Cmd\+Enter on macOS\) sends/);
  assert.equal(press(sidebar, 'Enter'), true, 'Enter starts a new line');
  assert.equal(press(sidebar, 'Enter', { ctrlKey: true }), false);
  assert.equal(press(sidebar, 'Enter', { metaKey: true }), false);
  assert.equal(runQueries(posted).length, 3);
});

test('an empty prompt is not sent, nor one while a request runs; Escape stops the request', () => {
  const sidebar = loadSidebar();
  const { dom, doc, posted } = sidebar;
  press(sidebar, 'Enter');
  assert.equal(runQueries(posted).length, 0, 'nothing to send');

  send(dom, { command: 'live', state: 'start', prompt: 'p', startedAt: 0 });
  (doc.getElementById('prompt') as HTMLTextAreaElement).value = 'Next';
  press(sidebar, 'Enter');
  assert.equal(runQueries(posted).length, 0);
  assert.equal(doc.getElementById('announcer')?.textContent, 'A request is running. Escape stops it.');

  doc.body.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true }));
  assert.deepEqual(JSON.parse(JSON.stringify(posted.pop())), { command: 'stop' });
  send(dom, { command: 'live', state: 'end', announce: 'Stopped' });
  posted.length = 0;
  doc.body.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true }));
  assert.deepEqual(posted, [], 'with no request running, Escape does nothing');
});

test('once the request starts, the composer clears; the chips stay when a hidden sidebar is shown again', () => {
  const { dom, doc } = loadSidebar();
  send(dom, { command: 'addContexts', contexts: ['@a.py'] });
  (doc.getElementById('prompt') as HTMLTextAreaElement).value = 'Draft';
  send(dom, { command: 'hydrate', formState: formState({ prompt: 'old', contexts: ['@old.py'], mode: 'ask' }) });
  assert.equal((doc.getElementById('prompt') as HTMLTextAreaElement).value, 'Draft', 'the draft is the sidebar’s own');
  assert.deepEqual(chips(doc), ['@a.py']);
  assert.equal((doc.getElementById('mode-ask') as HTMLInputElement).checked, true);
  send(dom, { command: 'sent' });
  assert.equal((doc.getElementById('prompt') as HTMLTextAreaElement).value, '');
  assert.deepEqual(chips(doc), []);
  assert.equal(doc.getElementById('chips')?.classList.contains('hidden'), true);
});

test('a chip goes with its button or with Backspace in an empty prompt, the selection first', () => {
  const sidebar = loadSidebar();
  const { dom, doc, posted } = sidebar;
  send(dom, { command: 'addContexts', contexts: ['@a.py', '@b.py', '@c.py'] });
  send(dom, { command: 'selection', attached: `${XSS_NAME}#1`, available: null });
  assert.equal(doc.querySelectorAll('#chips img').length, 0, 'the selection is named as text');
  const remove = doc.querySelector('#chips .chip-file .chip-remove') as HTMLButtonElement;
  assert.equal(remove.getAttribute('aria-label'), 'Remove @a.py');
  remove.click();
  assert.deepEqual(chips(doc), ['@b.py', '@c.py', `${XSS_NAME}#1`]);
  assert.equal(doc.activeElement?.id, 'prompt', 'the caret goes back to the prompt');

  assert.equal(press(sidebar, 'Backspace'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(posted.pop())), { command: 'removeSelection' });
  assert.deepEqual(chips(doc), ['@b.py', '@c.py']);
  press(sidebar, 'Backspace');
  assert.deepEqual(chips(doc), ['@b.py']);
  (doc.getElementById('prompt') as HTMLTextAreaElement).value = 'x';
  assert.equal(press(sidebar, 'Backspace'), true, 'Backspace edits a prompt that has text');
  assert.deepEqual(chips(doc), ['@b.py']);
});

test('the editor’s selection is offered as a dashed chip, added only by a click', () => {
  const { dom, doc, posted } = loadSidebar();
  send(dom, { command: 'selection', attached: null, available: 'src/app.py#4-6' });
  const offer = doc.getElementById('add-selection') as HTMLButtonElement;
  assert.equal(offer.textContent, '+ src/app.py#4-6');
  assert.equal(offer.getAttribute('aria-label'), 'Add the selection src/app.py#4-6');
  assert.deepEqual(posted, [], 'nothing is added without the click');
  offer.click();
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ command: 'addSelection' }]);
  send(dom, { command: 'selection', attached: null, available: null });
  assert.equal(doc.getElementById('add-selection'), null);
  assert.equal(doc.getElementById('chips')?.classList.contains('hidden'), true);
});

test('Up in an empty prompt brings back earlier requests with their chips; Down goes back', () => {
  const entry = (prompt: string, contexts?: string[]): QueryResult => ({ response: 'r', cwd: '/w', timestamp: 0, prompt, contexts, model: 'm' });
  const sidebar = loadSidebar([entry('first', ['@a.py']), entry('second')]);
  const { dom, doc } = sidebar;
  const prompt = doc.getElementById('prompt') as HTMLTextAreaElement;
  send(dom, { command: 'addContexts', contexts: ['@draft.py'] });

  assert.equal(press(sidebar, 'ArrowUp'), false);
  assert.equal(prompt.value, 'second');
  assert.deepEqual(chips(doc), []);
  press(sidebar, 'ArrowUp');
  assert.equal(prompt.value, 'first');
  assert.deepEqual(chips(doc), ['@a.py']);
  assert.equal(press(sidebar, 'ArrowUp'), false, 'the oldest stays');
  assert.equal(prompt.value, 'first');
  press(sidebar, 'ArrowDown');
  assert.equal(prompt.value, 'second');
  press(sidebar, 'ArrowDown');
  assert.equal(prompt.value, '');
  assert.deepEqual(chips(doc), ['@draft.py'], 'the chips that were there come back');
  assert.equal(press(sidebar, 'ArrowDown'), true, 'not recalling: Down is the textarea’s');

  prompt.value = 'typed';
  assert.equal(press(sidebar, 'ArrowUp'), true, 'a prompt with text keeps its Up');
  assert.equal(prompt.value, 'typed');
});

test('the @ button starts a mention at the caret', async () => {
  const sidebar = loadSidebar();
  const { doc, posted } = sidebar;
  const prompt = doc.getElementById('prompt') as HTMLTextAreaElement;
  prompt.value = 'Explain';
  prompt.selectionStart = prompt.selectionEnd = 7;
  (doc.getElementById('add-file') as HTMLButtonElement).click();
  assert.equal(prompt.value, 'Explain @');
  assert.equal(doc.activeElement, prompt);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual((posted as Search[]).filter((m) => m.command === 'searchFiles').map((m) => m.query), ['']);
});

// ADR-0024: Ask or Edit, kept by the extension for this workspace.
test('the mode toggle shows the mode, posts a change at once, and submits it', () => {
  const { dom, doc, posted } = loadSidebar([], undefined, { mode: 'ask' });
  const ask = doc.getElementById('mode-ask') as HTMLInputElement;
  const edit = doc.getElementById('mode-edit') as HTMLInputElement;
  const hint = doc.getElementById('mode-hint') as HTMLElement;
  assert.equal(ask.checked, true);
  assert.equal(hint.textContent, MODE_HINTS.ask);

  edit.checked = true;
  edit.dispatchEvent(new dom.window.Event('change'));
  assert.deepEqual(JSON.parse(JSON.stringify(posted.pop())), { command: 'setMode', mode: 'edit' });
  assert.equal(hint.textContent, MODE_HINTS.edit);

  ask.checked = true;
  ask.dispatchEvent(new dom.window.Event('change'));
  (doc.getElementById('prompt') as HTMLTextAreaElement).value = 'What does main.py do?';
  doc.getElementById('assistant-form')?.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  const message = posted.pop() as { command: string; data: Record<string, unknown> };
  assert.equal(message.command, 'runQuery');
  assert.equal(message.data.mode, 'ask');
});

test('a mode chosen from the Command Palette, or restored, shows on the toggle', () => {
  const { dom, doc } = loadSidebar();
  const send = (data: Record<string, unknown>) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data }));
  const ask = doc.getElementById('mode-ask') as HTMLInputElement;
  send({ command: 'mode', mode: 'ask' });
  assert.equal(ask.checked, true);
  assert.equal(doc.getElementById('mode-hint')?.textContent, MODE_HINTS.ask);
  send({ command: 'mode', mode: 'bypass' });
  assert.equal(ask.checked, true, 'an unknown mode is ignored');
  send({ command: 'hydrate', formState: formState({ mode: 'edit' }) });
  assert.equal((doc.getElementById('mode-edit') as HTMLInputElement).checked, true);
});

// Phase 4: the request in progress streams into the sidebar, and Stop asks the extension to stop it.
function live(dom: JSDOM, data: Record<string, unknown>) {
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'live', ...data } }));
}

const row = (label: string, extra: Record<string, unknown> = {}) => ({ kind: 'read', label, ...extra });

test('the live view shows the prompt, a row per action and the streamed answer', () => {
  const { dom, doc } = loadSidebar();
  const section = doc.getElementById('live');
  assert.ok(section?.classList.contains('hidden'), 'hidden until a request starts');
  live(dom, { state: 'start', prompt: 'Summarise README.md', startedAt: Date.now(), action: 'Reading the request' });
  live(dom, { state: 'step', index: 0, step: row('Read README.md') });
  live(dom, { state: 'text', delta: 'The project ' });
  live(dom, { state: 'text', delta: 'is a local agent.' });
  assert.equal(section?.classList.contains('hidden'), false);
  assert.equal(doc.getElementById('live-prompt')?.textContent, 'Summarise README.md');
  assert.deepEqual([...doc.querySelectorAll('#live-steps li')].map((li) => li.textContent), ['Read README.md']);
  assert.equal(doc.getElementById('live-text')?.textContent, 'The project is a local agent.');
  assert.equal((doc.getElementById('run') as HTMLButtonElement).disabled, true, 'one request at a time');
  live(dom, { state: 'end', announce: 'Answer ready' });
  assert.ok(section?.classList.contains('hidden'));
  assert.equal((doc.getElementById('run') as HTMLButtonElement).disabled, false);
});

test('the header shows the elapsed time and the current action', async () => {
  const { dom, doc } = loadSidebar();
  // Half a second into the 42nd second: the tick is timed by the monotonic
  // clock but shows Date.now(), so a whole second can read as 999 ms.
  live(dom, { state: 'start', prompt: 'p', startedAt: Date.now() - 42_500, action: 'Reading the request' });
  assert.equal(doc.getElementById('live-clock')?.textContent, '0:42', 'counted from the start of the run');
  assert.equal(doc.getElementById('live-action')?.textContent, 'Reading the request');
  live(dom, { state: 'action', text: 'Reading math_ops.py' });
  assert.equal(doc.getElementById('live-action')?.textContent, 'Reading math_ops.py');
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(doc.getElementById('live-clock')?.textContent, '0:43', 'it ticks each second');
});

test('a tool result updates its row in place, with a failure mark and its output', () => {
  const { dom, doc } = loadSidebar();
  live(dom, { state: 'start', prompt: 'p' });
  live(dom, { state: 'step', index: 0, step: row('Read missing.py') });
  live(dom, { state: 'step', index: 0, step: row('Read missing.py', { failed: true, detail: 'Error: no such file' }) });
  const rows = doc.querySelectorAll('#live-steps li');
  assert.equal(rows.length, 1);
  assert.ok(rows[0].classList.contains('failed'));
  assert.equal(rows[0].querySelector('.step-failed')?.textContent, 'failed');
  assert.equal(rows[0].querySelector('details pre')?.textContent, 'Error: no such file');
  assert.equal((rows[0].querySelector('details') as HTMLDetailsElement).open, false, 'collapsed by default');
});

// ADR-0026: a command's row says whether the user approved it, and shows what it printed.
test('a command row shows the answer to its dialog, and its output without a click', () => {
  const { dom, doc } = loadSidebar();
  live(dom, { state: 'start', prompt: 'p' });
  const output = "Command ['pytest', '-q'] succeeded:\n2 passed";
  live(dom, { state: 'step', index: 0, step: { kind: 'command', label: 'Run pytest -q', approval: 'approved', detail: output } });
  live(dom, { state: 'step', index: 1, step: { kind: 'command', label: 'Run git push', approval: 'refused' } });
  const rows = doc.querySelectorAll('#live-steps li');
  assert.equal(rows[0].querySelector('.step-approved')?.textContent, 'approved');
  assert.equal((rows[0].querySelector('details') as HTMLDetailsElement).open, true, "a command's output is open");
  assert.equal(rows[0].querySelector('details pre')?.textContent, output);
  assert.equal(rows[1].textContent, 'Run git push refused');
  assert.equal(rows[1].classList.contains('failed'), false, 'a refused command did not fail');
});

test('screen readers hear milestones, not the streamed text (UX-4)', () => {
  const { dom, doc } = loadSidebar();
  const announcer = doc.getElementById('announcer');
  assert.equal(announcer?.getAttribute('role'), 'status');
  const liveText = doc.getElementById('live-text');
  assert.ok(liveText);
  assert.equal(liveText.closest('[aria-live], [role="status"], [role="log"], [role="alert"]'), null, 'the answer streams outside any live region');
  assert.equal(doc.getElementById('live-steps')?.closest('[aria-live], [role="status"]'), null);

  live(dom, { state: 'start', prompt: 'p' });
  assert.equal(announcer?.textContent, 'Started');
  live(dom, { state: 'action', text: 'Reading a.py' });
  assert.equal(announcer?.textContent, 'Started', 'actions are announced at most every few seconds');
  live(dom, { state: 'text', delta: 'many words' });
  assert.equal(announcer?.textContent, 'Started');
  live(dom, { state: 'end', announce: 'Answer ready: 2 changes proposed' });
  assert.equal(announcer?.textContent, 'Answer ready: 2 changes proposed');
});

test('streamed text containing HTML stays text', () => {
  const { dom, doc } = loadSidebar();
  live(dom, { state: 'start', prompt: XSS_NAME, action: XSS_NAME });
  live(dom, { state: 'step', index: 0, step: { kind: XSS_NAME, label: XSS_NAME, detail: XSS_NAME } });
  live(dom, { state: 'action', text: XSS_NAME });
  live(dom, { state: 'text', delta: XSS_NAME });
  assert.equal(doc.querySelectorAll('#live img').length, 0);
  assert.equal(doc.getElementById('live-text')?.textContent, XSS_NAME);
  assert.equal(doc.getElementById('live-action')?.textContent, XSS_NAME);
  assert.ok(doc.querySelector('#live-steps li')?.classList.contains('step-tool'), 'an unknown kind is not used as a class');
});

test('Stop posts a stop message once', () => {
  const { dom, doc, posted } = loadSidebar();
  live(dom, { state: 'start', prompt: 'x' });
  const stop = doc.getElementById('stop') as HTMLButtonElement;
  stop.click();
  assert.equal(JSON.stringify(posted), JSON.stringify([{ command: 'stop' }]));
  assert.equal(stop.disabled, true);
  assert.equal(stop.getAttribute('aria-label'), 'Stop the request');
  assert.ok(stop.classList.contains('secondary'), 'not styled as an error');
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
  const names = [...doc.querySelectorAll('.change-action[data-id]')].map((b) => b.getAttribute('aria-label'));
  assert.deepEqual(names, ['Review a.py', 'Apply a.py', 'Reject a.py', 'Review b.py', 'Apply b.py', 'Reject b.py']);
  (doc.querySelector('[data-id="xs1-2"][data-action="applyChange"]') as HTMLButtonElement).click();
  (doc.querySelector('[data-action="rejectAll"]') as HTMLButtonElement).click();
  (doc.querySelector('[data-action="applyAll"]') as HTMLButtonElement).click();
  assert.equal(
    JSON.stringify(posted),
    JSON.stringify([
      { command: 'applyChange', id: 'xs1-2' },
      { command: 'rejectAll', setId: 'xs1' },
      { command: 'applyAll', setId: 'xs1' },
    ])
  );
});

test('Undo apply posts its set id', () => {
  const entry: QueryResult = {
    response: 'Done.',
    cwd: '/w',
    timestamp: 0,
    prompt: 'p',
    model: 'm',
    changeSetId: 'xs1',
    changes: [{ id: 'xs1-1', path: 'a.py', isNew: false, status: 'applied' }],
  };
  assert.equal(loadSidebar([entry]).doc.querySelector('[data-action="undoApply"]'), null, 'only when it can undo');
  const { doc, posted } = loadSidebar([entry], (setId) => setId === 'xs1');
  (doc.querySelector('[data-action="undoApply"]') as HTMLButtonElement).click();
  assert.equal(JSON.stringify(posted), JSON.stringify([{ command: 'undoApply', setId: 'xs1' }]));
});

// PERF-4: answers are added and updated in place, not by rebuilding the page.
function send(dom: JSDOM, data: Record<string, unknown>) {
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data }));
}

test('new answers are added at the end, oldest first, and replaced in place (UX-9)', () => {
  const { dom, doc } = loadSidebar();
  assert.ok(doc.getElementById('empty'));
  send(dom, { command: 'addEntry', html: '<section class="entry" data-index="0">first</section>' });
  send(dom, { command: 'addEntry', html: '<section class="entry" data-index="1">second</section>' });
  assert.equal(doc.getElementById('empty'), null);
  const texts = () => [...doc.querySelectorAll('.entry')].map((e) => e.textContent);
  assert.deepEqual(texts(), ['first', 'second']);
  send(dom, { command: 'replaceEntry', index: 0, html: '<section class="entry" data-index="0">first, applied</section>' });
  assert.deepEqual(texts(), ['first, applied', 'second']);
});

// UX-9: the newest answer shows from its request, and stays so when the view is
// resized and text above it rewraps, until the user scrolls. jsdom has no layout,
// so the entry's position, the scroll and the resize are played by hand.
test('the newest answer stays at the top through a resize, until the user scrolls', () => {
  const entry = (prompt: string): QueryResult => ({ response: 'r', cwd: '/w', timestamp: 0, prompt, model: 'm' });
  let top = 300;
  let scrollTop = 0;
  const resized: (() => void)[] = [];
  const { dom, doc } = loadSidebar([entry('first'), entry('second')], undefined, {}, (window) => {
    const entries = window.document.querySelectorAll('.entry');
    Object.defineProperty(entries[entries.length - 1], 'offsetTop', { get: () => top });
    Object.defineProperty(window.document.getElementById('transcript'), 'scrollTop', {
      get: () => scrollTop,
      set: (value: number) => (scrollTop = value),
    });
    Object.assign(window, {
      ResizeObserver: class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe() {}
      },
    });
  });
  assert.equal(scrollTop, 292, 'opens at the newest request');

  top = 340;
  resized.forEach((callback) => callback());
  assert.equal(scrollTop, 332, 'a resize keeps it at the top');

  scrollTop = 100;
  doc.getElementById('transcript')!.dispatchEvent(new dom.window.Event('scroll'));
  top = 400;
  resized.forEach((callback) => callback());
  assert.equal(scrollTop, 100, 'after the user scrolls, a resize leaves the scroll alone');
});

test('the Copy button posts its message', () => {
  const entry: QueryResult = { response: 'r', cwd: '/w', timestamp: 0, prompt: 'p', model: 'm' };
  const { doc, posted } = loadSidebar([entry]);
  (doc.querySelector('.entry .copy') as HTMLButtonElement).click();
  assert.equal(JSON.stringify(posted), JSON.stringify([{ command: 'copy', index: 0 }]));
});

// UX-9: the empty transcript offers requests to start from; one fills the composer, unsent.
test('an example request fills the composer without sending it', () => {
  const { dom, doc, posted } = loadSidebar();
  const examples = [...doc.querySelectorAll('#empty button.example')] as HTMLButtonElement[];
  assert.equal(examples.length, 3);
  examples[2].click();
  const prompt = doc.getElementById('prompt') as HTMLTextAreaElement;
  assert.equal(prompt.value, "Create a file hello.py that prints 'Hello, world!'");
  assert.equal(doc.activeElement, prompt);
  assert.equal(posted.length, 0, 'nothing is sent until Run');
  assert.ok(dom);
});

// ADR-0027: the model label opens VS Code's picker, which offers only installed models.
test('the model label opens the picker and shows the model chosen there', () => {
  const { dom, doc, posted } = loadSidebar([], undefined, { model: 'qwen3:4b' });
  const label = doc.getElementById('model-button') as HTMLButtonElement;
  const prompt = doc.getElementById('prompt') as HTMLTextAreaElement;
  prompt.value = 'half-typed question';
  label.click();
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ command: 'selectModel' }]);
  send(dom, { command: 'model', model: XSS_NAME });
  assert.equal(label.textContent, XSS_NAME, 'set as text, never HTML');
  assert.equal(label.getAttribute('aria-label'), `Model: ${XSS_NAME}. Choose an installed model`);
  assert.equal(doc.querySelectorAll('#model-button img').length, 0);
  assert.equal(prompt.value, 'half-typed question', 'a model chosen in the picker leaves the prompt alone');
});

// UX-1: Check again's result shows on its card, not in a status line.
test('a note on a card is set as text and announced', () => {
  const failed: QueryResult = { response: '', outcome: 'failed', error: 'Cannot reach Ollama at http://127.0.0.1:11434.', cwd: '/w', timestamp: 0, prompt: 'p', model: 'm' };
  const { dom, doc } = loadSidebar([failed]);
  send(dom, { command: 'outcomeNote', index: 0, text: XSS_NAME });
  send(dom, { command: 'outcomeNote', index: 0, text: 'Ollama is still not reachable.' });
  const notes = doc.querySelectorAll('.entry .outcome .outcome-note');
  assert.equal(notes.length, 1, 'the note is updated, not repeated');
  assert.equal(notes[0].textContent, 'Ollama is still not reachable.');
  assert.equal(doc.getElementById('announcer')?.textContent, 'Ollama is still not reachable.');
  assert.equal(doc.querySelectorAll('.entry img').length, 0);
  send(dom, { command: 'outcomeNote', index: 7, text: 'no such entry' });
});

// UX-1: a failed or stopped run stays in the history, with the next step for its kind.
const failedRun = (error: string, extra: Partial<QueryResult> = {}): QueryResult => ({
  response: '',
  outcome: 'failed',
  error,
  cwd: '/w',
  timestamp: 0,
  prompt: 'Add a function',
  model: 'qwen3:4b',
  steps: 0,
  ...extra,
});

const CARDS: [string, QueryResult, string[]][] = [
  [
    'Ollama unreachable',
    failedRun('Cannot reach Ollama at http://127.0.0.1:11434. Start Ollama (for example `sudo systemctl start ollama`), then try again.', { failure: 'ollama_unreachable' }),
    ['checkOllama', 'runAgain'],
  ],
  ['a missing model', failedRun("Ollama has no model named 'qwen3:4b'.", { failure: 'model_missing' }), ['chooseModel', 'runAgain']],
  [
    'Python that cannot start',
    failedRun('Could not start /nonexistent/python3: spawn /nonexistent/python3 ENOENT. Check localCodeAssistant.pythonPath.', { failure: 'python_missing' }),
    ['openPythonSetting'],
  ],
  ['the step limit', failedRun('Stopped after 10 steps without a final answer.', { failure: 'step_limit', steps: 10 }), ['runAgain', 'editPrompt']],
  ['too many failed actions', failedRun('Stopped after 3 failed actions. The last: Error.', { failure: 'tool_errors' }), ['runAgain', 'editPrompt']],
  ['a stop', { ...failedRun(''), outcome: 'stopped', error: undefined, steps: 3 }, ['runAgain', 'editPrompt']],
  ['an unknown error, saved without a kind', failedRun('The model call failed: RuntimeError: boom'), ['showOutput', 'runAgain']],
];

for (const [name, entry, actions] of CARDS) {
  test(`a run that ended with ${name} keeps its card and offers ${actions.join(', ')}`, () => {
    const { doc, posted } = loadSidebar([entry]);
    const card = doc.querySelector('.entry .outcome');
    assert.ok(card, 'the run stays in the history');
    const buttons = [...card.querySelectorAll('button.outcome-action')] as HTMLButtonElement[];
    assert.deepEqual(buttons.map((b) => b.dataset.action), actions);
    assert.equal(doc.querySelector('.entry .copy'), null, 'nothing to copy');
    buttons[0].click();
    assert.equal(JSON.stringify(posted), JSON.stringify([{ command: 'outcomeAction', action: actions[0], index: 0 }]));
  });
}

test('the error renders as Markdown, so a command reads as code', () => {
  const { doc } = loadSidebar([CARDS[0][1]]);
  assert.equal(doc.querySelector('.outcome-error code')?.textContent, 'sudo systemctl start ollama');
});

test('a stopped run says after how many steps', () => {
  const { doc } = loadSidebar([CARDS[5][1]]);
  assert.equal(doc.querySelector('.outcome-title')?.textContent, 'Stopped after 3 steps');
});

test('a finished run keeps its actions, collapsed', () => {
  const entry: QueryResult = {
    response: 'Done.',
    cwd: '/w',
    timestamp: 0,
    prompt: 'p',
    model: 'm',
    timeline: [
      { kind: 'read', label: 'Read a.py', detail: 'x = 1' },
      { kind: 'edit', label: 'Edit a.py', failed: true },
    ],
  };
  const { doc } = loadSidebar([entry]);
  const steps = doc.querySelector('.entry details.run-steps') as HTMLDetailsElement;
  assert.ok(steps);
  assert.equal(steps.open, false);
  assert.equal(steps.querySelector('summary')?.textContent, '2 actions');
  assert.deepEqual([...steps.querySelectorAll('.step-label')].map((el) => el.textContent), ['Read a.py', 'Edit a.py']);
  assert.ok(steps.querySelectorAll('.step')[1].classList.contains('failed'));
  assert.equal(doc.querySelector('.entry')?.getAttribute('role'), 'article');
  assert.equal(doc.querySelector('.entry')?.getAttribute('aria-label'), 'Request: p');
});

test("a finished run's summary names the commands it ran and refused, and keeps their rows", () => {
  const entry: QueryResult = {
    response: 'Done.',
    cwd: '/w',
    timestamp: 0,
    prompt: 'p',
    model: 'm',
    timeline: [
      { kind: 'read', label: 'Read a.py', detail: 'x = 1' },
      { kind: 'command', label: 'Run pytest -q', approval: 'approved', detail: "Command ['pytest', '-q'] failed (exit code 1):\nF" },
      { kind: 'command', label: 'Run git push', approval: 'refused' },
    ],
  };
  const { doc } = loadSidebar([entry]);
  const steps = doc.querySelector('.entry details.run-steps') as HTMLDetailsElement;
  assert.equal(steps.querySelector('summary')?.textContent, '3 actions, 1 command run, 1 refused');
  assert.equal(steps.open, false, 'the actions stay collapsed');
  const rows = steps.querySelectorAll('.step');
  assert.equal((rows[0].querySelector('details') as HTMLDetailsElement).open, false, 'a read stays collapsed');
  assert.equal((rows[1].querySelector('details') as HTMLDetailsElement).open, true, "a command's output is open");
  assert.equal(rows[1].querySelector('.step-approved')?.textContent, 'approved');
  assert.equal(rows[2].querySelector('.step-refused')?.textContent, 'refused');
});

test('Copy confirms on its own button, and Edit prompt fills the form', () => {
  const entry: QueryResult = { response: 'r', cwd: '/w', timestamp: 0, prompt: 'p', model: 'm' };
  const { dom, doc } = loadSidebar([entry]);
  send(dom, { command: 'copied', index: 0 });
  assert.equal(doc.querySelector('.entry .copy')?.textContent, 'Copied');
  send(dom, { command: 'setPrompt', prompt: 'Add a function', contexts: ['@a.py', 3, 'a note'] });
  assert.equal((doc.getElementById('prompt') as HTMLTextAreaElement).value, 'Add a function');
  assert.deepEqual(chips(doc), ['@a.py', 'a note'], 'a note kept by an older request is a chip too');
  assert.equal(doc.querySelector('#chips .chip-note .chip-label')?.textContent, 'a note');
  assert.equal(doc.activeElement?.id, 'prompt');
});
