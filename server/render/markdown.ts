// Markdown to HTML, on the server: the prompt dialog's preview. `marked` does
// the parsing. Raw HTML in the text is shown as text, never as markup — a
// `data-*` attribute in it would be a Datastar expression on the dashboard's
// page — and a link goes only to http(s).
import { Marked } from 'marked';
import { escapeHtml } from '../lib/helpers.ts';

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html: ({ text }) => escapeHtml(text),
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      return /^https?:\/\//i.test(href) ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${label}</a>` : label;
    },
    image: ({ text }) => escapeHtml(text),
  },
});

export function markdown(text: string): string {
  return marked.parse(text, { async: false });
}
