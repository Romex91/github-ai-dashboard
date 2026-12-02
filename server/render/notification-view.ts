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

/** One event in a few words. The feed and the notification title both start with it. */
export function headline(event: DashEvent): string {
  if (event.kind === 'comment') {
    const what = event.comments > 1 ? `${event.comments} new comments` : 'New comment';
    if (!event.by) return what;
    return event.comments > 1 ? `${what}, latest from @${event.by}` : `${what} from @${event.by}`;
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
      title: headline(event),
      body: [`${event.repo.split('/').pop()} #${event.number} ${event.title}`, event.checks.join(', '), event.statusText].filter(Boolean).join('\n'),
      url: event.url,
    })),
  });
}
