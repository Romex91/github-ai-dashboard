// How a notification is worded: the line the tray and the TV list, and the
// desktop notification the tray app shows.
//
// The one renderer whose output is not only HTML: notificationsJson's reader is
// tray/main.mjs, which hands title and body to the operating system as they are.
import type { DashEvent, DashEventKind } from '../../shared/types.ts';

/** What each kind is called where it is switched on and off. */
export const KIND_LABELS: Record<DashEventKind, string> = {
  comment: 'New comments',
  'ci-failed': 'CI failed on my PRs',
  'ci-passed': 'CI passed on my PRs',
  new: 'Review requests, mentions, assignments',
  status: 'Merged, closed, reopened, draft or ready, new commits',
};

/** A comment's text on one line, as GitHub shows it: no HTML comments (a bot's markers), and runs of spaces as one. */
export function commentText(event: DashEvent): string {
  return event.body.replace(/<!--[\s\S]*?-->/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Who did it, as a notification names them. */
const who = (event: DashEvent): string => (event.by ? `@${event.by}` : 'Someone');
const REVIEWED: Record<string, string> = { APPROVED: 'approved', CHANGES_REQUESTED: 'requested changes', DISMISSED: 'had a review dismissed' };
const whoDid = (event: DashEvent): string => `${who(event)}${event.review && REVIEWED[event.review] ? ` ${REVIEWED[event.review]}` : ''}`;
const by = (event: DashEvent): string => (event.by ? ` by @${event.by}` : '');

/** A comment, or a mention in one: who said it, then what, word for word. */
export function saysWho(event: DashEvent): boolean {
  return event.what === 'comment' || (event.what === 'mentioned' && !!event.body);
}

/**
 * One notification in a line: a comment is who said it and what, word for
 * word; a review request is why my review was asked for, as its AI read it;
 * anything else is what happened, and who did it.
 */
export function headline(event: DashEvent): string {
  if (saysWho(event)) {
    const text = commentText(event);
    return text ? `${whoDid(event)}: ${text}` : event.review && REVIEWED[event.review] ? whoDid(event) : `${who(event)} reviewed, with no text`;
  }
  switch (event.what) {
    case 'comment': // said above
    case 'mentioned': return `You were mentioned in the description${by(event)}`;
    case 'review-requested':
      return event.judged?.text ? `Review requested because ${event.judged.text}` : `Review requested${event.detail ? ` of @${event.detail}` : ''}${by(event)}`;
    case 'assigned': return `Assigned to you${by(event)}`;
    case 'ci-failed': return `CI failed${event.detail ? `: ${event.detail}` : ''}`;
    case 'ci-passed': return 'CI passed';
    case 'merged': return `Merged${by(event)}`;
    case 'closed': return `Closed${by(event)}`;
    case 'reopened': return `Reopened${by(event)}`;
    case 'ready': return `Ready for review${by(event)}`;
    case 'draft': return `Turned back into a draft${by(event)}`;
    case 'force-pushed': return `Force-pushed${by(event)}`;
    case 'commits': return `${event.detail === '1' ? 'A new commit' : `${event.detail} new commits`}${by(event)}`;
  }
}

/** The body of the tray app's poll: one desktop notification each, oldest first. */
export function notificationsJson(events: DashEvent[]): string {
  return JSON.stringify({
    notifications: events.map((event) => ({
      key: event.key,
      // Why, then the row it is about — repo, number, title — as text: the
      // operating system draws a notification, so this is as much of the row as
      // it can carry. A comment is too long for a title: the title says who, the
      // body starts with what.
      title: event.what === 'comment' ? `Comment from ${who(event)}` : saysWho(event) ? `Mentioned by ${who(event)}` : headline(event),
      body: [saysWho(event) ? commentText(event) : '', `${event.repo.split('/').pop()} #${event.number} ${event.title}`].filter(Boolean).join('\n'),
      url: event.url,
    })),
  });
}
