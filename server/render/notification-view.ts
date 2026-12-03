// Turns the service's events into the desktop notifications the tray app shows.
//
// The one renderer whose output is not HTML: its reader is tray/main.mjs, which
// hands title and body to the operating system as they are.
import type { DashEvent, DashEventKind, Section } from '../../shared/types.ts';

/** How a row that just arrived is announced, by the section it arrived in, when no AI has said more. */
const ARRIVED: Partial<Record<Section, string>> = {
  review: 'Review requested',
  mentioned: 'You were mentioned',
  'mentioned-issue': 'You were mentioned',
  'assigned-issue': 'Issue assigned to you',
};

/** What each kind is called where it is switched on and off. */
export const KIND_LABELS: Record<DashEventKind, string> = {
  comment: 'New comments',
  'ci-failed': 'CI failed on my PRs',
  'ci-passed': 'CI passed on my PRs',
  new: 'Review requests, mentions, assignments',
  status: 'Merged, closed, approved, new commits and other changes',
};

/** A comment's text on one line: newlines and runs of spaces become one space. */
export function commentText(event: DashEvent): string {
  return event.body.replace(/\s+/g, ' ').trim();
}

/** Who said it, as a notification names them — and what their review decided, when it is one. */
const who = (event: DashEvent): string => (event.by ? `@${event.by}` : 'Someone');
const REVIEWED: Record<string, string> = { APPROVED: 'approved', CHANGES_REQUESTED: 'requested changes', DISMISSED: 'had a review dismissed' };
const whoDid = (event: DashEvent): string => `${who(event)}${event.review && REVIEWED[event.review] ? ` ${REVIEWED[event.review]}` : ''}`;

/** A comment, or the comment I was mentioned in: who said it, then what, word for word. */
export function saysWho(event: DashEvent): boolean {
  return event.kind === 'comment' || (event.kind === 'new' && !!event.by);
}

/**
 * One event in a line: a comment is who said it and what, word for word; a
 * review request is why my review was asked for, as its AI read it; a status
 * change is what changed. The feed line and the notification both are this.
 */
export function headline(event: DashEvent): string {
  if (saysWho(event)) {
    const text = commentText(event);
    return text ? `${whoDid(event)}: ${text}` : event.review && REVIEWED[event.review] ? whoDid(event) : `${who(event)} reviewed, with no text`;
  }
  if (event.kind === 'ci-failed') return `CI failed${event.checks.length ? `: ${event.checks.join(', ')}` : ''}`;
  if (event.kind === 'ci-passed') return 'CI passed';
  if (event.kind === 'new') {
    if (event.section === 'review' && event.judged?.text) return `Review requested because ${event.judged.text}`;
    if (event.section === 'mentioned' || event.section === 'mentioned-issue') return 'You were mentioned in the description';
    return ARRIVED[event.section] ?? 'New on your dashboard';
  }
  // An event saved before status changes were named has none to list.
  const changes = event.changes ?? [];
  return changes.length ? `${changes[0]!.charAt(0).toUpperCase()}${changes.join(', ').slice(1)}` : 'Status changed';
}

/** The body of the tray app's poll: one notification per event, oldest first. */
export function notificationsJson(events: DashEvent[]): string {
  return JSON.stringify({
    notifications: events.map((event) => ({
      id: event.id,
      // Why, then the row it is about — repo, number, title — as text: the
      // operating system draws a notification, so this is as much of the row as
      // it can carry. A comment is too long for a title: the title says who, the
      // body starts with what.
      title: event.kind === 'comment' ? `Comment from ${who(event)}` : saysWho(event) ? `Mentioned by ${who(event)}` : headline(event),
      body: [saysWho(event) ? commentText(event) : '', `${event.repo.split('/').pop()} #${event.number} ${event.title}`].filter(Boolean).join('\n'),
      url: event.url,
    })),
  });
}
