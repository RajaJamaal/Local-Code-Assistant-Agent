// SEC-3: the sidebar script renders workspace file names as text, never as HTML.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { renderWebviewHtml } from '../src/lib/html';
import { formState, XSS_NAME } from './helpers';

const SCRIPT = readFileSync(join(__dirname, '..', '..', 'media', 'webview.js'), 'utf8');

function loadSidebar() {
  const html = renderWebviewHtml({
    cspSource: 'test',
    nonce: 'n',
    scriptUri: 'about:blank',
    styleUri: 'about:blank',
    history: [],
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
