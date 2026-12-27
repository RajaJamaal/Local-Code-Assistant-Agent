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

function loadSidebar(history: QueryResult[] = [], canUndo?: (setId: string) => boolean, form: Partial<FormState> = {}) {
  const html = renderWebviewHtml({
    cspSource: 'test',
    nonce: 'n',
    scriptUri: 'about:blank',
    styleUri: 'about:blank',
    history,
    canUndo,
    form: formState(form),
    defaultStrategy: 'constrained',
    defaultModel: 'phi4-mini:3.8b',
  });
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  opened.push(dom);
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
  assert.equal(message.data.mode, 'edit');
  assert.equal('backend' in message.data, false);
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
  live(dom, { state: 'start', prompt: 'p', startedAt: Date.now() - 42_000, action: 'Reading the request' });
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
  send(dom, { command: 'setPrompt', prompt: 'Add a function', contexts: ['@a.py', 3] });
  assert.equal((doc.getElementById('prompt') as HTMLTextAreaElement).value, 'Add a function');
  assert.equal((doc.getElementById('context') as HTMLInputElement).value, '@a.py');
  assert.equal(doc.activeElement?.id, 'prompt');
});
