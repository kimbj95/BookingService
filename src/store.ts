import type { Booking, TimelineEvent } from './types.js';

// In-memory persistence. Single-process only; resets on restart (mock service).

const bookings = new Map<string, Booking>();
const timelines = new Map<string, TimelineEvent[]>();

// Idempotency layer #1 (API): client Idempotency-Key -> bookingId.
const idempotencyIndex = new Map<string, string>();

export const store = {
  // ── bookings ──
  createBooking(b: Booking): Booking {
    bookings.set(b.id, b);
    timelines.set(b.id, []);
    return b;
  },

  getBooking(id: string): Booking | undefined {
    return bookings.get(id);
  },

  updateBooking(id: string, patch: Partial<Booking>): Booking | undefined {
    const existing = bookings.get(id);
    if (!existing) return undefined;
    const updated: Booking = { ...existing, ...patch, updatedAt: nowIso() };
    bookings.set(id, updated);
    return updated;
  },

  // ── timeline ──
  appendTimeline(bookingId: string, event: TimelineEvent): void {
    const list = timelines.get(bookingId) ?? [];
    list.push(event);
    timelines.set(bookingId, list);
  },

  getTimeline(bookingId: string): TimelineEvent[] | undefined {
    return timelines.get(bookingId);
  },

  // ── idempotency index ──
  getBookingIdByKey(key: string): string | undefined {
    return idempotencyIndex.get(key);
  },

  linkKeyToBooking(key: string, bookingId: string): void {
    idempotencyIndex.set(key, bookingId);
  },
};

export function nowIso(): string {
  return new Date().toISOString();
}
