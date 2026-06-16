import { randomUUID } from 'node:crypto';
import { store } from '../src/store.js';
import { runBookingSaga, type SagaContext } from '../src/inngest/bookingWorkflow.js';
import type { Booking, BookingRequestedEvent, FailDirectives, TimelineEvent } from '../src/types.js';

// A fake `step` that models the parts of Inngest's execution semantics that
// matter for the saga:
//  • step-level retries — a throwing step callback runs up to `retries`+1 times
//    before the error propagates into the function body (where compensation
//    runs);
//  • memoization — a completed step's result is cached and the callback is not
//    re-run; a terminally-failed step re-throws its cached error.
// We invoke `runBookingSaga` once and let retries happen inside `step.run`,
// which produces the same logical outcome as Inngest re-invoking the function.
function makeStep(retries: number) {
  type Cell = { ok: true; value: unknown } | { ok: false; error: unknown };
  const memo = new Map<string, Cell>();
  return {
    async run<T>(id: string, fn: () => Promise<T>): Promise<T> {
      const cached = memo.get(id);
      if (cached) {
        if (cached.ok) return cached.value as T;
        throw cached.error;
      }
      let lastErr: unknown;
      for (let a = 0; a <= retries; a++) {
        try {
          const value = await fn();
          memo.set(id, { ok: true, value });
          return value;
        } catch (e) {
          lastErr = e;
        }
      }
      memo.set(id, { ok: false, error: lastErr });
      throw lastErr;
    },
  };
}

export type DriveResult = {
  bookingId: string;
  result: Awaited<ReturnType<typeof runBookingSaga>>;
  booking: Booking;
  timeline: TimelineEvent[];
  types: string[]; // timeline event types, in order
};

// Create a booking in the store (as the endpoint would) and drive the saga to
// completion through the fake step harness.
export async function driveSaga(
  opts: { offerId?: string; amountCents?: number; currency?: string; fail?: FailDirectives; retries?: number } = {},
): Promise<DriveResult> {
  const idempotencyKey = `test-${randomUUID()}`;
  const bookingId = `bkg_${randomUUID()}`;
  const request = {
    offerId: opts.offerId ?? 'offer_1',
    amountCents: opts.amountCents ?? 4200,
    currency: opts.currency ?? 'USD',
  };
  const now = new Date('2026-06-15T00:00:00.000Z').toISOString();
  store.createBooking({
    id: bookingId,
    idempotencyKey,
    request,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  });

  const event: BookingRequestedEvent['data'] = { bookingId, idempotencyKey, request, fail: opts.fail ?? {} };
  const ctx: SagaContext = { event: { data: event }, step: makeStep(opts.retries ?? 3), attempt: 0 };

  const result = await runBookingSaga(ctx);
  const booking = store.getBooking(bookingId)!;
  const timeline = store.getTimeline(bookingId) ?? [];
  return { bookingId, result, booking, timeline, types: timeline.map((e) => e.type) };
}

export function count(types: string[], type: string): number {
  return types.filter((t) => t === type).length;
}
