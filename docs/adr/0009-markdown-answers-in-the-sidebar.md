# ADR-0009: Render answers as Markdown with markdown-it, raw HTML off

- Status: Accepted
- Date: 2026-12-11
- Phase: 5 (`feat/extension-ux`)
- Findings: HYG-5, SEC-3

## Context

The model answers in Markdown: headings, lists and fenced code. Until now the sidebar showed that text as it was, so code blocks lost their shape and could not be copied on their own.

The answer is untrusted text. It comes from a small model that reads workspace files, and a file can contain instructions that make the model write HTML or a link. Phase 2 (SEC-3) made the sidebar render everything as text under a Content Security Policy with a nonce. Rendering Markdown means turning model text into HTML again, so the renderer has to keep that guarantee.

## Decision

**markdown-it renders answers in the extension, not in the webview.** `src/lib/markdown.ts` configures it as follows:

- **Raw HTML is off** (`html: false`). `<img onerror=…>` or `<script>` in an answer is shown as text.
- **Images are off.** An image would load a URL as soon as the answer appears.
- **Links are allowed only to `http:`, `https:` and `mailto:`.** Other links stay text, which rules out `javascript:`, `data:`, `file:` and `command:` URIs. VS Code opens an allowed link in the browser, outside the webview.
- **Code fences get a Copy button.** The code is escaped and wrapped in `<pre><code>`.

The extension sends the rendered HTML to the webview, which inserts it only as an entry built by the extension's own renderer. The user's prompt is never rendered as Markdown: it stays escaped text.

markdown-it is the extension's first runtime dependency, so `.vscodeignore` now ships production `node_modules` in the `.vsix`.

## Alternatives considered

- **Render in the webview with a bundled library.** The webview's CSP would have to allow another script, and the rendering would be harder to test. Rendering in the extension is tested with `node:test`, and the same HTML goes to jsdom in the webview tests.
- **marked plus DOMPurify.** marked emits raw HTML by default, which then has to be sanitised. Turning raw HTML off at the source is simpler to reason about than cleaning it up afterwards.
- **A hand-written subset (code fences only).** It would be smaller, but lists, tables and inline code are common in answers, and a home-made parser is a likelier source of escaping bugs.

## Consequences

- Answers read like chat answers in other editors, and code can be copied with one click.
- One runtime dependency, about 80 files in the `.vsix`. `npm audit` in CI covers it.
- If the model writes HTML on purpose, the user sees it as text. That is the intended trade.
