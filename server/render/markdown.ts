// Markdown to HTML, on the server: the prompt dialog's preview. `marked` does
// the parsing. Raw HTML in the text is shown as text, never as markup — a
// `data-*` attribute in it would be a Datastar expression on the dashboard's
// page — and a link goes only to http(s).
import { Marked } from 'marked';
import { escapeHtml } from '../lib/helpers.ts';

/** `fileUrl`: where the page finds a file the text names, or null for one it does not know: that one is its words. An image is drawn, a link to one saves it. */
const parser = (fileUrl: (path: string) => string | null): Marked => new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html: ({ text }) => escapeHtml(text),
    link({ href, tokens, text }) {
      const label = this.parser.parseInline(tokens);
      if (/^https?:\/\//i.test(href)) return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${label}</a>`;
      const url = fileUrl(href);
      return url ? `<a href="${escapeHtml(url)}" download="${escapeHtml(text)}">${label}</a>` : label;
    },
    image({ href, text }) {
      const url = fileUrl(href);
      return url ? `<a href="${escapeHtml(url)}" target="_blank"><img src="${escapeHtml(url)}" alt="${escapeHtml(text)}"/></a>` : escapeHtml(text);
    },
  },
});

const withoutFiles = parser(() => null);

export function markdown(text: string, fileUrl?: (path: string) => string | null): string {
  return (fileUrl ? parser(fileUrl) : withoutFiles).parse(text, { async: false });
}
