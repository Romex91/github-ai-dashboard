// Turns the service's events into the desktop notifications the tray app shows.
//
// The one renderer whose output is not HTML: its reader is tray/main.mjs, which
// hands title and body to the operating system as they are.
import type { DashEvent, DashEventKind, Section } from '../../shared/types.ts';

/** How a row that just arrived is announced, by the section it arrived in. */
const ARRIVED: Partial<Record<Section, string>> = {
  review: 'Review requested',
  mentioned: 'You were mentioned',
  'mentioned-issue': 'You were mentioned',
  'assigned-issue': 'Issue assigned to you',
};

/** What each kind is called where it is switched on and off. */
export const KIND_LABELS: Record<DashEventKind, string> = {
  comment: 'New comments',
  'ci-failed': 'CI failed',
  'ci-passed': 'CI passed',
  new: 'Review requests, mentions, assignments',
  status: 'Other status changes',
};

/** A comment's text on one line: newlines and runs of spaces become one space. */
export function commentText(event: DashEvent): string {
  return event.body.replace(/\s+/g, ' ').trim();
}

/** One event in a few words: a comment is who said it and what. The feed line and the notification title both are this. */
export function headline(event: DashEvent): string {
  if (event.kind === 'comment') {
    const who = event.by ? `@${event.by}` : 'Someone';
    const text = commentText(event);
    return text ? `${who}: ${text}` : `${who} commented`;
  }
  if (event.kind === 'ci-failed') return 'CI failed';
  if (event.kind === 'ci-passed') return 'CI passed';
  if (event.kind === 'new') return ARRIVED[event.section] ?? 'New on your dashboard';
  return 'Status changed';
}

/** The body of the tray app's poll: one notification per event, oldest first. */
export function notificationsJson(events: DashEvent[]): string {
  return JSON.stringify({
    notifications: events.map((event) => ({
      id: event.id,
      // Why, then the row it is about — repo, number, title, failing checks, status — as text:
      // the operating system draws a notification, so this is as much of the row as it can carry.
      // A comment's text is too long for a title: the title says who, the body starts with what.
      title: event.kind === 'comment' ? `Comment from ${event.by ? `@${event.by}` : 'someone'}` : headline(event),
      body: [event.kind === 'comment' ? commentText(event) : '', `${event.repo.split('/').pop()} #${event.number} ${event.title}`, event.checks.join(', '), event.statusText].filter(Boolean).join('\n'),
      url: event.url,
    })),
  });
}
