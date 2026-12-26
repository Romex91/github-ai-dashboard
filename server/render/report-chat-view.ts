// A decision report's "Chat about it": the same conversation view as a
// question's dialog (threadView), as a page of its own, which the report shows
// in a frame in its right column. While the report waits for a pick, what is
// typed here goes to its agent as the user's words (the decision is answered
// with them), and the report is told so: it then waits for what comes next.

import type { ChatFile, LateChat, ReportChat } from '../../shared/types.ts';
import { ARTIFACT_CSS, takesFiles, threadView } from './artifact-view.ts';
import { escapeHtml } from '../lib/helpers.ts';
import { attr, ESC_LEAVES_REPORT, href } from './row-render.ts';

/** The chat (ReportChat) and the report it is about, as its page names it: the checkout, its id and its key. */
export interface ReportChatPage extends ReportChat {
  late: LateChat;
  checkout: string;
  id: string;
  key: string;
  query: string;
}

/** Which files these are: when each was put in. */
const ages = (files: ChatFile[]): string => files.map(({ at }) => at).join();

/** The chat page, with the files put in and not sent yet. Its reply, once the dashboard took it, tells the report (reportChatSent). */
export function reportChatPage(page: ReportChatPage, unsent: ChatFile[]): string {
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
    + `<body data-signals="{_chatWords: sessionStorage.getItem(${attr(JSON.stringify(draft))}) || '', _chatFiles: ${attr(JSON.stringify(unsent))}, _streamError: null}"`
      + ` data-effect="${attr(`$_chatWords ? sessionStorage.setItem(${JSON.stringify(draft)}, $_chatWords) : sessionStorage.removeItem(${JSON.stringify(draft)})`)}">`
      + `<div hidden data-effect="$_streamError && console.error($_streamError)"></div>`
      // Each change of the files goes to the dashboard, which keeps them; not the ones it just drew the page with.
      + `<div hidden data-kept="${attr(ages(unsent))}" data-effect="${attr(`((now) => now !== el.dataset.kept && (el.dataset.kept = now, @post('${href('/api/chat-files', { checkout, id, key }, query)}', {filterSignals: {include: /^_chatFiles$/, exclude: /^$/}})))($_chatFiles.map(({ at }) => at).join())`)}"></div>`
      // The report sizes its frame to what this holds: told now and whenever the box over the posts grows.
      // And that the user is typing: it opens nothing over them then.
      + `<div class="q-modal qa-page" data-testid="report-chat"${takesFiles('_chatFiles')} data-on:input="${attr(`window.parent.postMessage({ghd: 'chat-typing'}, '*')`)}" data-init="${attr(`new ResizeObserver(() => window.parent.postMessage({ghd: 'chat-height', h: [...el.children].reduce((sum, part) => sum + part.scrollHeight, 0) + 16}, '*')).observe(el)`)}">`
        + reportChatLate(page.late)
        + reportChatThread(page)
      + `</div>`
      // The report's stream says that something was said: the thread is drawn again in place. Loaded again, the page went blank and changed its height twice.
      + `<div hidden data-on:message__window="${attr(`evt.source === window.parent && evt.data?.ghd === 'chat-refresh' && @get('${href('/api/report-chat', { checkout, id, key }, query)}', {filterSignals: {include: /^$/}})`)}"></div>`
      // The machine that words wait for was tried again: the report's stream has the count. The chat there cannot be read meanwhile, so nothing is fetched.
      + `<div hidden data-on:message__window="evt.source === window.parent && evt.data?.ghd === 'chat-late' && ($_lateTries = evt.data.tries)"></div>`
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
  const send = `window.parent.postMessage({ghd: 'chat-sending'}, '*'), @post('${href('/api/report-chat', { checkout, id, key }, query)}', {filterSignals: {include: /^_chat(Words|Files)$/, exclude: /^$/}})`;
  return `<div id="report-chat-thread">${threadView(null, posts, Buffer.from(checkout, 'base64url').toString(), open ? { send, signal: '_chatWords', files: '_chatFiles', hint: pending ? 'Ask a question or request a change…' : 'Add another message…' } : null, '', '', true, held)}</div>`;
}

/** What the user typed while the agent's machine could not be reached: the dashboard has it, and says when it goes out. */
export function reportChatLate({ machine, tries, words }: LateChat): string {
  return `<div id="report-chat-late" data-testid="report-chat-late">${words.length ? `<div class="qa-late" data-signals="{_lateTries: ${tries}}"><span class="qa-spinner"></span> <b>${escapeHtml(machine)} cannot be reached.</b> <span data-testid="late-tries" data-text="$_lateTries === 1 ? 'Tried once.' : 'Tried ' + $_lateTries + ' times.'"></span> This is sent as soon as it is back:${words.map(({ text, files }) => `<p>${escapeHtml([text, files ? `(${files} file${files === 1 ? '' : 's'})` : ''].filter(Boolean).join('\n'))}</p>`).join('')}</div>` : ''}</div>`;
}

/** The dashboard took the words: the report around this page waits for the next question. Never the words themselves: Datastar reads an `@get(` in them as its own. */
export function reportChatSent(): string {
  return `<div id="chat-sent" data-init="${attr(`window.parent.postMessage({ghd: 'chat-sent', at: ${Date.now()}}, '*')`)}"></div>`;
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
        .qa-page .qa-keys { color: #8b949e; }
        .qa-page .qa-reply { flex: none; margin-top: 0; }
        .qa-page .qa-keys { margin-bottom: 14px; }
        .qa-page .qa-wait { gap: 12px; margin: 0 0 14px; padding: 12px 14px; color: #e3b341; background: #272115; border: 2px solid #9e6a03; border-radius: 10px; font-size: 15px; font-weight: 600; }
        .qa-late { margin: 0 0 14px; padding: 12px 14px; color: #e3b341; background: #272115; border: 2px solid #9e6a03; border-radius: 10px; overflow-wrap: anywhere; }
        .qa-late .qa-spinner { display: inline-block; vertical-align: -1px; margin-right: 4px; }
        .qa-late p { margin: 8px 0 0; color: #e6edf3; white-space: pre-wrap; }
        .qa-page .qa-reply textarea { background: #0d1117; color: #e6edf3; border-color: #30363d; font-size: 14px; }
        .qa-page .qa-keys, .qa-page .qa-files { flex: none; }
`;
