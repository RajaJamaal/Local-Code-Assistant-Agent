// SEC-3: the sidebar's HTML and Content Security Policy.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  actionsSummary,
  ASK_NOTE,
  contentSecurityPolicy,
  createNonce,
  EXAMPLE_PROMPTS,
  formatDuration,
  KEY_HINTS,
  MODE_HINTS,
  PROMPT_HELP,
  PROMPT_PLACEHOLDER,
  renderChanges,
  renderHistory,
  renderWebviewHtml,
} from '../src/lib/html';
import { QueryResult } from '../src/lib/types';
import { formState, XSS_NAME } from './helpers';

function render(overrides: Partial<Parameters<typeof renderWebviewHtml>[0]> = {}) {
  return renderWebviewHtml({
    cspSource: 'vscode-webview://test',
    nonce: 'abc123',
    scriptUri: 'vscode-webview://test/media/webview.js',
    styleUri: 'vscode-webview://test/media/webview.css',
    history: [],
    form: formState(),
    defaultModel: 'phi4-mini:3.8b',
    ...overrides,
  });
}

test('the CSP allows no inline script or style, only the nonce', () => {
  const csp = contentSecurityPolicy('vscode-webview://test', 'abc123');
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.match(csp, /script-src 'nonce-abc123'/);
  assert.match(csp, /default-src 'none'/);
});

test('every script carries the nonce, and there are no inline handlers or styles', () => {
  const html = render();
  const doc = new JSDOM(html).window.document;
  const scripts = [...doc.querySelectorAll('script')];
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].getAttribute('nonce'), 'abc123');
  assert.equal(scripts[0].textContent, '');
  assert.equal(doc.querySelectorAll('style, [style]').length, 0);
  const handlers = [...doc.querySelectorAll('*')].flatMap((el) =>
    [...el.attributes].filter((a) => a.name.startsWith('on')).map((a) => a.name)
  );
  assert.deepEqual(handlers, []);
});

test('history, prompt and context values are escaped', () => {
  const html = render({
    form: formState({ prompt: XSS_NAME, contexts: [`@${XSS_NAME}`], model: '"><script>x</script>' }),
    history: [
      {
        response: XSS_NAME,
        prompt: XSS_NAME,
        contexts: [XSS_NAME],
        cwd: '/w',
        filePath: XSS_NAME,
        timestamp: 0,
        strategy: XSS_NAME,
        model: XSS_NAME,
      },
    ],
  });
  const doc = new JSDOM(html).window.document;
  assert.equal(doc.querySelectorAll('img').length, 0);
  assert.equal(doc.querySelectorAll('script').length, 1);
  assert.match(doc.querySelector('#responses .bubble.assistant')?.textContent ?? '', /<img src=x onerror=alert\(1\)>\.py/);
});

// ADR-0027: the model is chosen only from installed ones; tool calling and the temperature are settings.
test('the sidebar has no developer settings: the model is a label that opens the picker', () => {
  const doc = new JSDOM(render({ form: formState({ model: 'qwen3:4b' }) })).window.document;
  for (const id of ['strategy', 'temperature', 'model', 'choose-model', 'backend', 'mode']) {
    assert.equal(doc.getElementById(id), null, `no #${id}`);
  }
  assert.equal(doc.querySelectorAll('select, input[type="range"], details.settings').length, 0);
  const label = doc.getElementById('model-button');
  assert.equal(label?.tagName, 'BUTTON');
  assert.equal(label?.textContent, 'qwen3:4b');
  assert.equal(label?.getAttribute('aria-label'), 'Model: qwen3:4b. Choose an installed model');
  const fallback = new JSDOM(render({ form: formState({ model: '' }), defaultModel: 'qwen3:4b' })).window.document;
  assert.equal(fallback.getElementById('model-button')?.textContent, 'qwen3:4b', 'the setting when none was chosen');
});

// UX-9: the transcript first, oldest first, and the composer pinned below it.
test('the composer comes after the transcript, and the request in progress is its last entry', () => {
  const doc = new JSDOM(render()).window.document;
  const order = [...doc.body.children].map((el) => el.id || el.tagName.toLowerCase());
  assert.deepEqual(order, ['transcript', 'announcer', 'assistant-form', 'script']);
  assert.deepEqual([...doc.getElementById('transcript')!.children].map((el) => el.id), ['responses', 'live']);
  assert.equal(doc.getElementById('assistant-form')?.classList.contains('composer'), true);
  assert.equal(doc.querySelector('.toolbar, #status-line, #clear-history, .tips'), null, 'no toolbar, status line or tips');
});

// UX-8: the view looks like a chat, so it says that each request starts fresh.
test('the composer says each request starts fresh, and how to add a file', () => {
  const doc = new JSDOM(render()).window.document;
  assert.equal(doc.getElementById('prompt')?.getAttribute('placeholder'), PROMPT_PLACEHOLDER);
  assert.match(PROMPT_PLACEHOLDER, /Each request starts fresh: type @ to add the files it needs/);
});

// ADR-0028: chips above the prompt, `@` in the prompt, and no Context field or selection note.
test('the composer has chips and an @ button, and no Context field', () => {
  const doc = new JSDOM(render()).window.document;
  assert.equal(doc.getElementById('context'), null);
  assert.equal(doc.getElementById('selection-note'), null, 'the selection is sent only when its chip is shown');
  const chips = doc.getElementById('chips');
  assert.equal(chips?.tagName, 'UL');
  assert.equal(chips?.classList.contains('hidden'), true, 'no chips until something is added');
  assert.equal(chips?.nextElementSibling?.classList.contains('prompt-box'), true, 'the chips are above the prompt');
  const prompt = doc.getElementById('prompt');
  assert.equal(prompt?.getAttribute('aria-controls'), 'context-dropdown');
  assert.equal(prompt?.parentElement?.querySelector('#context-dropdown')?.getAttribute('role'), 'listbox');
  assert.equal(doc.getElementById('add-file')?.getAttribute('aria-label'), 'Add a file or folder');
});

test('the prompt says which key sends it', () => {
  const doc = new JSDOM(render()).window.document;
  assert.equal(doc.getElementById('prompt')?.getAttribute('aria-describedby'), 'prompt-keys');
  assert.equal(doc.getElementById('prompt-keys')?.textContent, `${KEY_HINTS.enter} ${PROMPT_HELP}`);
  assert.equal(doc.getElementById('run')?.getAttribute('title'), KEY_HINTS.enter);
  assert.equal(doc.getElementById('assistant-form')?.getAttribute('data-send-with'), 'enter');
  const ctrl = new JSDOM(render({ sendWith: 'ctrlEnter' })).window.document;
  assert.equal(ctrl.getElementById('prompt-keys')?.textContent, `${KEY_HINTS.ctrlEnter} ${PROMPT_HELP}`);
  assert.equal(ctrl.getElementById('assistant-form')?.getAttribute('data-send-with'), 'ctrlEnter');
});

test('an entry keeps its prompt and chips for Up, and shows the selection it was sent with', () => {
  const entry: QueryResult = {
    response: 'r', cwd: '/w', timestamp: 0, prompt: 'Explain "this"', contexts: ['@a.py'], selection: 'a.py#2-4', model: 'm',
  };
  const doc = new JSDOM(render({ history: [entry] })).window.document;
  const section = doc.querySelector('.entry');
  assert.equal(section?.getAttribute('data-prompt'), 'Explain "this"');
  assert.deepEqual(JSON.parse(section?.getAttribute('data-contexts') ?? ''), ['@a.py'], 'the selection is not recalled: its text is not kept');
  assert.equal(section?.querySelector('.contexts')?.textContent, 'With: @a.py, a.py#2-4');
});

test('the form has an Ask and Edit toggle, set to the mode, with a hint (ADR-0024)', () => {
  const doc = new JSDOM(render({ form: formState({ mode: 'ask' }) })).window.document;
  const radios = [...doc.querySelectorAll<HTMLInputElement>('.mode-toggle input[name="mode"]')];
  assert.deepEqual(radios.map((r) => [r.value, r.checked]), [['ask', true], ['edit', false]]);
  const labels = [...doc.querySelectorAll('.mode-toggle label')].map((l) => [l.getAttribute('for'), l.textContent]);
  assert.deepEqual(labels, [['mode-ask', 'Ask'], ['mode-edit', 'Edit']]);
  assert.equal(doc.querySelector('.mode-toggle legend')?.textContent, 'Mode');
  assert.equal(doc.querySelector('.mode-toggle')?.getAttribute('aria-describedby'), 'mode-hint');
  assert.equal(doc.getElementById('mode-hint')?.textContent, MODE_HINTS.ask);

  const plain = new JSDOM(render()).window.document;
  assert.equal(plain.querySelector<HTMLInputElement>('#mode-edit')?.checked, true, 'Edit by default');
});

test('an answer in Ask mode says nothing was changed, and its details name the mode', () => {
  const base: QueryResult = { response: 'r', prompt: 'p', cwd: '/w', timestamp: 0, model: 'm' };
  const legacy = { ...base, mode: 'agent' } as unknown as QueryResult; // saved before 0.2
  const entries: QueryResult[] = [
    { ...base, mode: 'ask' },
    { ...base, mode: 'edit' },
    { ...base, mode: 'ask', outcome: 'failed', error: 'Cannot reach Ollama.' },
    legacy,
  ];
  const doc = new JSDOM(renderHistory(entries)).window.document;
  const notes = [...doc.querySelectorAll('.entry')].map((e) => e.querySelector('.mode-note')?.textContent);
  assert.deepEqual(notes, [ASK_NOTE, undefined, undefined, undefined], 'only an Ask answer has the note');
  const modes = [...doc.querySelectorAll('.entry')].map((e) =>
    [...e.querySelectorAll('.run-details dt')].find((dt) => dt.textContent === 'Mode')?.nextElementSibling?.textContent
  );
  assert.deepEqual(modes, ['Ask', 'Edit', 'Ask', undefined]);
});

test('history shows time, duration and steps, the rest under Details, and tolerates entries saved before 0.2', () => {
  const entry = {
    response: 'r', prompt: 'p', cwd: '/w', timestamp: 0, model: 'm', strategy: 'constrained', steps: 3, elapsedSeconds: 41.5,
    usage: { promptTokens: 900, completionTokens: 40, totalTokens: 940 },
    timings: [{ step: 0, seconds: 4.62 }, { step: 1, seconds: 12.3 }],
  };
  const legacy = { response: 'r', prompt: 'p', cwd: '/w', timestamp: 0, model: 'm', backend: 'langgraph', mode: 'agent' } as unknown as QueryResult;
  const doc = new JSDOM(render({ history: [legacy, entry] })).window.document;
  const metas = [...doc.querySelectorAll('.meta')].map((m) => m.textContent ?? '');
  assert.doesNotMatch(metas[0], /·/, 'oldest first; an old entry shows only its time');
  assert.match(metas[1], / · 42 s · 3 steps$/);
  const details = [...doc.querySelectorAll('.run-details')].map((d) =>
    [...d.querySelectorAll('dt')].map((dt) => `${dt.textContent}: ${dt.nextElementSibling?.textContent}`)
  );
  assert.deepEqual(details[0], ['Model: m']);
  assert.deepEqual(details[1], [
    'Model: m',
    'Tool calling: constrained',
    'Tokens: 900 read, 40 written',
    'Model calls: request 4.6 s, 12 s',
  ], 'the usage shows (BUG-5)');
  assert.equal((doc.querySelector('.run-details') as HTMLDetailsElement).open, false);
});

test('durations read as seconds, then minutes', () => {
  assert.deepEqual([0.14, 4.62, 41.5, 64, 600].map(formatDuration), ['0.1 s', '4.6 s', '42 s', '1:04', '10:00']);
});

test('answers render as Markdown, prompts as text', () => {
  const entry = { response: '**Done.**\n\n```py\nx = 1\n```', prompt: '**not bold**', cwd: '/w', timestamp: 0, model: 'm' };
  const doc = new JSDOM(render({ history: [entry] })).window.document;
  assert.equal(doc.querySelector('#responses .bubble.assistant strong')?.textContent, 'Done.');
  assert.ok(doc.querySelector('#responses .bubble.assistant .code-block .copy-code'));
  assert.equal(doc.querySelector('#responses .bubble.user')?.textContent, '**not bold**');
});

test('an empty history offers example requests, and the oldest answer comes first', () => {
  const empty = new JSDOM(renderHistory([])).window.document;
  assert.deepEqual([...empty.querySelectorAll('#empty button.example')].map((b) => b.textContent), [...EXAMPLE_PROMPTS]);
  const older = { response: 'old', prompt: 'p', cwd: '/w', timestamp: 0, model: 'm' };
  const newer = { ...older, response: 'new' };
  const doc = new JSDOM(renderHistory([older, newer])).window.document;
  assert.deepEqual(
    [...doc.querySelectorAll('.entry')].map((e) => [e.getAttribute('data-index'), e.querySelector('.assistant')?.textContent?.trim()]),
    [
      ['0', 'old'],
      ['1', 'new'],
    ]
  );
  const labels = [...doc.querySelectorAll('.entry')[0].querySelectorAll('.speaker')].map((el) => el.textContent);
  assert.deepEqual(labels, ['Request', 'Answer'], 'a transcript of requests and answers (UX-8)');
});

test('nonces are random', () => {
  assert.notEqual(createNonce(), createNonce());
  assert.ok(createNonce().length >= 22);
});

// ADR-0006: an answer lists its proposed changes, with actions that depend on their status.
test('proposed changes are listed with their actions, and their paths escaped', () => {
  const doc = new JSDOM(
    renderChanges(
      [
        { id: 'xs1-1', path: XSS_NAME, isNew: true, status: 'pending' },
        { id: 'xs1-2', path: 'a.py', isNew: false, status: 'applied' },
        { id: 'xs1-3', path: 'b.py', isNew: false, status: 'expired' },
      ],
      'xs1'
    )
  ).window.document;
  assert.equal(doc.querySelectorAll('img').length, 0);
  const rows = [...doc.querySelectorAll('.change')];
  assert.equal(rows[0].querySelector('.change-name')?.textContent, XSS_NAME);
  assert.equal(rows[0].querySelector('.change-path')?.getAttribute('title'), XSS_NAME);
  const actions = (row: Element) => [...row.querySelectorAll('button')].map((b) => b.getAttribute('data-action'));
  // The one change still waiting is applied from the header, so its row offers Review alone.
  assert.deepEqual(actions(rows[0]), ['reviewChange']);
  assert.deepEqual(actions(rows[1]), ['openChange']);
  assert.deepEqual(actions(rows[2]), []);
  assert.match(rows[2].textContent ?? '', /expired/);
  const header = doc.querySelector('.changes-header');
  assert.deepEqual(
    [...(header?.querySelectorAll('button') ?? [])].map((b) => [b.textContent, b.getAttribute('aria-label')]),
    [
      ['Apply', `Apply: ${XSS_NAME}`],
      ['Reject', `Reject: ${XSS_NAME}`],
    ]
  );
});

// UX-5: the set is reviewed as a whole, with one primary button.
test('the change card totals the files and lines, and has one primary button', () => {
  const doc = new JSDOM(
    renderChanges(
      [
        { id: 'xs1-1', path: 'src/pkg/math_ops.py', isNew: false, status: 'pending', added: 2, removed: 1 },
        { id: 'xs1-2', path: 'tests/test_math_ops.py', isNew: true, status: 'pending', added: 5, removed: 0 },
      ],
      'xs1'
    )
  ).window.document;
  const totals = doc.querySelector('.change-totals');
  assert.equal(totals?.querySelector('[aria-hidden="true"]')?.textContent, '+7 −1');
  assert.match(totals?.textContent ?? '', /^2 files · /);
  assert.equal(totals?.querySelector('.visually-hidden')?.textContent, '7 lines added, 1 removed');
  const first = doc.querySelector('.change');
  assert.equal(first?.querySelector('.change-name')?.textContent, 'math_ops.py');
  assert.equal(first?.querySelector('.change-folder')?.textContent, 'src/pkg');
  assert.equal(first?.querySelector('.change-stat .visually-hidden')?.textContent, '2 lines added, 1 removed');
  const buttons = [...doc.querySelectorAll('button')];
  const primary = buttons.filter((b) => !b.classList.contains('secondary'));
  assert.deepEqual(
    primary.map((b) => [b.textContent, b.getAttribute('data-action'), b.getAttribute('aria-label')]),
    [['Apply all', 'applyAll', 'Apply all: 2 changes']]
  );
  assert.equal(buttons.length, 2 + 3 * 2, 'Apply all, Reject all, and Review, Apply, Reject for each file');
  assert.equal(doc.querySelector('.change-problems'), null);
});

test('history from before the line counts shows no counts', () => {
  const doc = new JSDOM(renderChanges([{ id: 'xs1-1', path: 'a.py', isNew: false, status: 'applied' }], 'xs1')).window
    .document;
  assert.equal(doc.querySelector('.change-stat'), null);
  assert.equal(doc.querySelector('.change-totals')?.textContent, '1 file');
  assert.equal(doc.querySelectorAll('.changes-header button').length, 0, 'nothing waits, so no set buttons');
  assert.equal(renderChanges([], 'xs1'), '');
});

test('Undo apply is offered, as a secondary button, when the extension can undo the set', () => {
  const applied = [
    { id: 'xs1-1', path: 'a.py', isNew: false, status: 'applied' as const, added: 1, removed: 1 },
    { id: 'xs1-2', path: 'b.py', isNew: false, status: 'pending' as const, added: 1, removed: 0 },
  ];
  const labels = (html: string) =>
    [...new JSDOM(html).window.document.querySelectorAll('.changes-header button')].map((b) => [
      b.getAttribute('data-action'),
      b.classList.contains('secondary'),
    ]);
  assert.deepEqual(labels(renderChanges(applied, 'xs1', { canUndo: true })), [
    ['applyAll', false],
    ['rejectAll', true],
    ['undoApply', true],
  ]);
  const done = applied.map((c) => ({ ...c, status: 'applied' as const }));
  assert.deepEqual(labels(renderChanges(done, 'xs1', { canUndo: true })), [['undoApply', true]]);
  assert.deepEqual(labels(renderChanges(done, 'xs1')), [], 'not after a reload of history from before 0.3');
});

test('problems the changes leave are shown, and the primary button says "anyway"', () => {
  const problems = ['tests/test_math_ops.py line 1: imports subtract from math_ops, which does not define subtract', XSS_NAME];
  const changes = [
    { id: 'xs1-1', path: 'math_ops.py', isNew: false, status: 'pending' as const, added: 1, removed: 1 },
    { id: 'xs1-2', path: 'tests/test_math_ops.py', isNew: false, status: 'pending' as const, added: 1, removed: 1 },
  ];
  const doc = new JSDOM(renderChanges(changes, 'xs1', { problems })).window.document;
  const warning = doc.querySelector('.change-problems');
  assert.match(warning?.querySelector('strong')?.textContent ?? '', /2 problems remain in the changed code$/);
  assert.deepEqual([...(warning?.querySelectorAll('li') ?? [])].map((li) => li.textContent), problems);
  assert.equal(doc.querySelectorAll('img').length, 0, 'problems are escaped');
  assert.equal(doc.querySelector('[data-action="applyAll"]')?.textContent, 'Apply all anyway');

  const one = new JSDOM(renderChanges(changes.slice(0, 1), 'xs1', { problems: problems.slice(0, 1) })).window.document;
  assert.match(one.querySelector('.change-problems strong')?.textContent ?? '', /1 problem remains/);
  assert.equal(one.querySelector('[data-action="applyAll"]')?.textContent, 'Apply anyway');

  const settled = changes.map((c) => ({ ...c, status: 'applied' as const }));
  const done = new JSDOM(renderChanges(settled, 'xs1', { problems })).window.document;
  assert.equal(done.querySelector('.change-problems'), null, 'shown only while a change waits');
});

// ADR-0026: a run's collapsed actions say whether it ran or refused a command.
test("the actions' summary counts the commands run and refused", () => {
  const read = { kind: 'read' as const, label: 'Read a.py' };
  const ran = { kind: 'command' as const, label: 'Run pytest', approval: 'approved' as const };
  const refused = { kind: 'command' as const, label: 'Run git push', approval: 'refused' as const };
  assert.equal(actionsSummary([read]), '1 action');
  assert.equal(actionsSummary([read, ran]), '2 actions, 1 command run');
  assert.equal(actionsSummary([read, refused, refused]), '3 actions, 2 commands refused');
  assert.equal(actionsSummary([ran, ran, refused]), '3 actions, 2 commands run, 1 refused');
  const unknown = { kind: 'command' as const, label: 'Run x', approval: 'maybe' } as unknown as typeof ran;
  assert.equal(actionsSummary([unknown]), '1 action', 'an answer saved by no version of the extension counts for nothing');
});

test('an answer saved in history is shown only if it is one the extension writes', () => {
  const entry: QueryResult = {
    response: 'r',
    cwd: '/w',
    timestamp: 0,
    prompt: 'p',
    model: 'm',
    timeline: [{ kind: 'command', label: 'Run x', approval: XSS_NAME as unknown as 'approved' }],
  };
  const dom = new JSDOM(renderHistory([entry]));
  const doc = dom.window.document;
  assert.equal(doc.querySelector('.step')?.textContent, 'Run x');
  assert.equal(doc.querySelector('img'), null);
});
