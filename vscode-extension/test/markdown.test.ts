// The model's text is untrusted: Markdown renders, HTML in it does not (SEC-3).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { renderMarkdown } from '../src/lib/markdown';
import { XSS_NAME } from './helpers';

function dom(markdown: string) {
  return new JSDOM(renderMarkdown(markdown)).window.document;
}

test('headings, emphasis, lists and inline code render', () => {
  const doc = dom('# Title\n\nSome **bold** and `code`.\n\n- one\n- two\n');
  assert.equal(doc.querySelector('h1')?.textContent, 'Title');
  assert.equal(doc.querySelector('strong')?.textContent, 'bold');
  assert.equal(doc.querySelector('p code')?.textContent, 'code');
  assert.equal(doc.querySelectorAll('li').length, 2);
});

test('a code block keeps its text and gets a Copy button', () => {
  const doc = dom('```python\ndef add(a, b):\n    return a + b\n```\n');
  const block = doc.querySelector('.code-block');
  assert.ok(block?.querySelector('button.copy-code'));
  assert.equal(block?.querySelector('pre code')?.textContent, 'def add(a, b):\n    return a + b\n');
  assert.equal(block?.querySelector('code')?.className, 'language-python');
});

test('HTML in the text is shown as text', () => {
  const doc = dom(`${XSS_NAME}\n\n<script>alert(1)</script>\n\n<a href="javascript:alert(1)">x</a>`);
  assert.equal(doc.querySelectorAll('img, script, a').length, 0);
  assert.ok(doc.body.textContent?.includes(XSS_NAME));
});

test('only http, https and mailto links become links', () => {
  const doc = dom('[a](https://example.com) [b](javascript:alert(1)) [c](file:///etc/passwd) [d](vscode://x) <mailto:me@example.com>');
  assert.deepEqual(
    [...doc.querySelectorAll('a')].map((a) => a.getAttribute('href')),
    ['https://example.com', 'mailto:me@example.com']
  );
});

test('images are not rendered', () => {
  assert.equal(dom('![tracker](https://example.com/p.png)').querySelectorAll('img').length, 0);
});

test('a code block language cannot break out of its attribute', () => {
  const doc = dom('```"><img src=x onerror=alert(1)>\nx\n```\n');
  assert.equal(doc.querySelectorAll('img').length, 0);
});
