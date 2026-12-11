// SEC-3: the sidebar's HTML and Content Security Policy.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { contentSecurityPolicy, createNonce, renderWebviewHtml } from '../src/lib/html';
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
  const entry = { response: 'r', prompt: 'p', cwd: '/w', timestamp: 0, model: 'm', strategy: 'constrained', steps: 3, elapsedSeconds: 41.5 };
  const legacy = { response: 'r', prompt: 'p', cwd: '/w', timestamp: 0, model: 'm', backend: 'langgraph', mode: 'agent' };
  const doc = new JSDOM(render({ history: [entry, legacy] })).window.document;
  const metas = [...doc.querySelectorAll('.meta')].map((m) => m.textContent ?? '');
  assert.match(metas[1], /Tool calling: constrained \| Model: m \| Temp: n\/a \| Steps: 3 in 41.5 s/);
  assert.match(metas[0], /Tool calling: n\/a/);
});

test('nonces are random', () => {
  assert.notEqual(createNonce(), createNonce());
  assert.ok(createNonce().length >= 22);
});
