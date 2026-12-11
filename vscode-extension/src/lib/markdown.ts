/**
 * Answers rendered as Markdown for the sidebar (Phase 5, SEC-3).
 *
 * The model's text is untrusted. markdown-it runs with raw HTML off, so any
 * tag in the text is shown as text. Links are kept only for http, https and
 * mailto; images are not rendered, and the sidebar's CSP would block them
 * anyway. Each code block gets a Copy button, which the sidebar script wires.
 */

import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
md.disable('image');

const SAFE_LINK = /^(https?:|mailto:)/i;
const validateLink = md.validateLink.bind(md);
md.validateLink = (url: string) => SAFE_LINK.test(url.trim()) && validateLink(url);

const fence = md.renderer.rules.fence;
md.renderer.rules.fence = (tokens, index, options, env, self) => {
  const code = fence ? fence(tokens, index, options, env, self) : self.renderToken(tokens, index, options);
  return `<div class="code-block"><button type="button" class="copy-code" title="Copy code">Copy</button>${code}</div>`;
};

/** The HTML for `text`. Everything in it is escaped or built by markdown-it. */
export function renderMarkdown(text: string): string {
  return md.render(text);
}
