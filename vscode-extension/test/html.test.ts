// SEC-3: the sidebar's HTML and Content Security Policy.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { contentSecurityPolicy, createNonce, renderChanges, renderHistory, renderWebviewHtml } from '../src/lib/html';
import { formState, XSS_NAME } from './helpers';

function render(overrides: Partial<Parameters<typeof renderWebviewHtml>[0]> = {}) {
  return renderWebviewHtml({
    cspSource: 'vscode-webview://test',
    nonce: 'abc123',
    scriptUri: 'vscode-webview://test/media/webview.js',
    styleUri: 'vscode-webview://test/media/webview.css',
    history: [],
    form: formState(),
    defaultStrategy: 'constrained',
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

test('the form offers the tool-calling strategies and no backend or mode', () => {
  const doc = new JSDOM(render({ form: formState({ strategy: 'native' }) })).window.document;
  const select = doc.getElementById('strategy') as HTMLSelectElement;
  assert.deepEqual([...select.options].map((o) => o.value), ['constrained', 'native']);
  assert.equal(select.value, 'native');
  assert.equal(doc.getElementById('backend'), null);
  assert.equal(doc.getElementById('mode'), null);
});

test('history shows steps and time, and tolerates entries saved before 0.2', () => {
  const entry = { response: 'r', prompt: 'p', cwd: '/w', timestamp: 0, model: 'm', strategy: 'constrained', steps: 3, elapsedSeconds: 41.5, usage: { promptTokens: 900, completionTokens: 40, totalTokens: 940 } };
  const legacy = { response: 'r', prompt: 'p', cwd: '/w', timestamp: 0, model: 'm', backend: 'langgraph', mode: 'agent' };
  const doc = new JSDOM(render({ history: [entry, legacy] })).window.document;
  const metas = [...doc.querySelectorAll('.meta')].map((m) => m.textContent ?? '');
  assert.match(metas[0], /· m$/, 'newest first; an old entry shows what it has');
  assert.match(metas[1], /· m · constrained · 3 steps · 41.5 s · 900 \+ 40 tokens$/, 'the usage line shows (BUG-5)');
});

test('answers render as Markdown, prompts as text', () => {
  const entry = { response: '**Done.**\n\n```py\nx = 1\n```', prompt: '**not bold**', cwd: '/w', timestamp: 0, model: 'm' };
  const doc = new JSDOM(render({ history: [entry] })).window.document;
  assert.equal(doc.querySelector('#responses .bubble.assistant strong')?.textContent, 'Done.');
  assert.ok(doc.querySelector('#responses .bubble.assistant .code-block .copy-code'));
  assert.equal(doc.querySelector('#responses .bubble.user')?.textContent, '**not bold**');
});

test('an empty history says so, and the newest answer comes first', () => {
  assert.match(renderHistory([]), /No answers yet/);
  const older = { response: 'old', prompt: 'p', cwd: '/w', timestamp: 0, model: 'm' };
  const newer = { ...older, response: 'new' };
  const doc = new JSDOM(renderHistory([older, newer])).window.document;
  assert.deepEqual(
    [...doc.querySelectorAll('.entry')].map((e) => [e.getAttribute('data-index'), e.querySelector('.assistant')?.textContent?.trim()]),
    [
      ['1', 'new'],
      ['0', 'old'],
    ]
  );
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
  assert.equal(rows[0].querySelector('.change-path')?.textContent, XSS_NAME);
  const actions = (row: Element) => [...row.querySelectorAll('button')].map((b) => b.getAttribute('data-action'));
  assert.deepEqual(actions(rows[0]), ['reviewChange', 'applyChange', 'rejectChange']);
  assert.deepEqual(actions(rows[1]), ['openChange']);
  assert.deepEqual(actions(rows[2]), []);
  assert.match(rows[2].textContent ?? '', /expired/);
  assert.equal(doc.querySelectorAll('[data-action="applyAll"]').length, 1);
});

test('Apply all appears only with more than one pending change', () => {
  const one = new JSDOM(renderChanges([{ id: 'xs1-1', path: 'a.py', isNew: false, status: 'pending' }], 'xs1')).window.document;
  assert.equal(one.querySelectorAll('[data-action="applyAll"]').length, 0);
  assert.equal(renderChanges([], 'xs1'), '');
});
