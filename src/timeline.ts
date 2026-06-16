import { store, nowIso } from './store.js';
import type { TimelineEvent } from './types.js';

// Thin helper so the workflow records consistent timeline entries.
export function record(
  bookingId: string,
  type: string,
  status: TimelineEvent['status'],
  data?: Record<string, unknown>,
): void {
  const event: TimelineEvent = { ts: nowIso(), type, status, data };
  store.appendTimeline(bookingId, event);
}
