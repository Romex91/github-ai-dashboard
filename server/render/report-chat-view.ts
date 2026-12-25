// A decision report's "Chat about it": the same conversation view as a
// question's dialog (threadView), as a page of its own, which the report shows
// in a frame in its right column. While the report waits for a pick, what is
// typed here goes to its agent as the user's words (the decision is answered
// with them), and the report is told so: it then waits for what comes next.

import type { ReportChat } from '../../shared/types.ts';
import { ARTIFACT_CSS, threadView } from './artifact-view.ts';
import { attr, ESC_LEAVES_REPORT, href } from './row-render.ts';

/** The chat (ReportChat) and the report it is about, as its page names it: the checkout, its id and its key. */
export interface ReportChatPage extends ReportChat {
  checkout: string;
  id: string;
  key: string;
  query: string;
}

/** The chat page. Its reply, once the dashboard took it, tells the report (reportChatSent). */
export function reportChatPage(page: ReportChatPage): string {
  const { checkout, id, key, decision, pending, query } = page;
  // What is typed is kept in the tab until it is sent: a reload (the dashboard restarted) or a new version of the decision puts it back,
  // with the cursor after it. Sent, the box empties and so does the draft.
  const draft = chatDraftKey(decision);
  return '<!DOCTYPE html>\n' + (
    `<html lang="en"><head>`
      + `<script src="/public/error-banner.ts"></script>`
      + `<meta charset="UTF-8"/><base target="_top"/>`
      + `<title>Chat about it</title>`
      + `<style>${ARTIFACT_CSS}${CHAT_CSS}</style>`
    + `</head>`
    + `<body data-signals="{_chatWords: sessionStorage.getItem(${attr(JSON.stringify(draft))}) || '', _streamError: null}"`
      + ` data-effect="${attr(`$_chatWords ? sessionStorage.setItem(${JSON.stringify(draft)}, $_chatWords) : sessionStorage.removeItem(${JSON.stringify(draft)})`)}">`
      + `<div hidden data-effect="$_streamError && console.error($_streamError)"></div>`
      // The report sizes its frame to what this holds: told now and whenever the box over the posts grows.
      // And that the user is typing: it opens nothing over them then.
      + `<div class="q-modal qa-page" data-testid="report-chat" data-on:input="${attr(`window.parent.postMessage({ghd: 'chat-typing'}, '*')`)}" data-init="${attr(`new ResizeObserver(() => window.parent.postMessage({ghd: 'chat-height', h: [...el.children].reduce((sum, part) => sum + part.scrollHeight, 0) + 16}, '*')).observe(el)`)}">`
        + reportChatThread(page)
      + `</div>`
      // The report's stream says that something was said: the thread is drawn again in place. Loaded again, the page went blank and changed its height twice.
      + `<div hidden data-on:message__window="${attr(`evt.source === window.parent && evt.data?.ghd === 'chat-refresh' && @get('${href('/api/report-chat', { checkout, id, key }, query)}', {filterSignals: {include: /^$/}})`)}"></div>`
      + ESC_LEAVES_REPORT
      + `<div id="chat-sent"></div>`
      + (pending ? `<div hidden data-init="${attr(`$_chatWords && document.querySelector('textarea').focus()`)}"></div>` : '')
      + `<script type="module" src="/public/vendor/datastar-1.0.3.js"></script>`
    + `</body></html>`
  );
}

/** The box to write in while the decision waits for a pick, then the wait for the agent, the page's only one, then what was said, the newest first (the user, 2026-12-24 and 25): drawn with the page, and again as that changes. */
export function reportChatThread({ checkout, id, key, posts, pending, open, held, query }: ReportChatPage): string {
  // The report is told first, so its own stream does not take the decision's end for an answer from elsewhere.
  const send = `window.parent.postMessage({ghd: 'chat-sending'}, '*'), @post('${href('/api/report-chat', { checkout, id, key }, query)}', {filterSignals: {include: /^_chatWords$/, exclude: /^$/}})`;
  return `<div id="report-chat-thread">${threadView(null, posts, open ? { send, signal: '_chatWords', hint: pending ? 'Ask, or ask for a change…' : 'Add another message…' } : null, 'Nothing said about earlier versions.', '', '', true, held)}</div>`;
}

/** The dashboard took the words: the report around this page shows them sent, and waits for the next question. */
export function reportChatSent(words: string): string {
  return `<div id="chat-sent" data-init="${attr(`window.parent.postMessage({ghd: 'chat-sent', words: ${JSON.stringify(words)}, at: ${Date.now()}}, '*')`)}"></div>`;
}

/** Where the tab keeps a report chat's unsent words. */
function chatDraftKey(decision: string): string {
  return `ghd-draft:chat:${decision}`;
}

// The report's look, not the dashboard's: the column stands among the report's dark columns, with no frame of its own.
const CHAT_CSS = `
        body { margin: 0; background: #0d1117; color: #e6edf3; font: 14px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; }
        /* As tall as what it holds: the report's scroll bar moves it. */
        .qa-page { position: static; transform: none; width: auto; max-height: none; border: 0; border-radius: 0; padding: 0; background: #0d1117; color: #e6edf3; display: flex; flex-direction: column; }
        .qa-page .qa { flex: none; overflow: visible; max-width: none; margin: 0; font-size: 14px; }
        .qa-page .qa-a + .qa-a { border-top-color: #30363d; }
        .qa-page .qa-a.qa-user { background: #161b22; border-left-color: #3fb950; }
        .qa-page .qa-tag { color: #a371f7; } .qa-page .qa-user .qa-tag { color: #3fb950; }
        .qa-page .md code, .qa-page .md pre { background: #161b22; }
        .qa-page .qa-empty, .qa-page .qa-version, .qa-page .qa-keys { color: #8b949e; }
        .qa-page .qa-empty { margin: 0 0 8px; }
        .qa-page .qa-reply { flex: none; margin-top: 0; }
        .qa-page .qa-keys { margin-bottom: 14px; }
        .qa-page .qa-wait { gap: 12px; margin: 0 0 14px; padding: 12px 14px; color: #e3b341; background: #272115; border: 2px solid #9e6a03; border-radius: 10px; font-size: 15px; font-weight: 600; }
        .qa-page .qa-reply textarea { background: #0d1117; color: #e6edf3; border-color: #30363d; font-size: 14px; }
        .qa-page .qa-keys { flex: none; }
`;
