import { inngest } from './client.js';
import { inventory, payment } from '../providers/index.js';
import { ProviderError } from '../providers/failures.js';
import { store } from '../store.js';
import { record } from '../timeline.js';
import type { BookingRequestedEvent } from '../types.js';

function kindOf(e: unknown): string {
  return e instanceof ProviderError ? e.kind : 'error';
}
function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Minimal structural view of the bits of the Inngest context the saga uses.
// Extracting the handler lets tests drive the saga with a fake step harness (no
// dev server); the real Inngest context stays assignable to this shape.
export type SagaContext = {
  event: { data: BookingRequestedEvent['data'] };
  step: { run<T>(id: string, fn: () => Promise<T>): Promise<T> };
  attempt: number;
};

// The booking saga: hold inventory -> charge payment -> consume inventory.
//
// • Each side effect runs inside a `step.run`, so it is memoized: a function
//   retry replays completed steps from cache and never re-executes hold/charge.
// • Retries let transient failures recover. A `lost-response` recovers because
//   the providers dedup on the idempotency key (no double hold/charge).
// • When a step exhausts its retries, `step.run` rejects into the function body;
//   we catch it and run the compensating actions for that quadrant, then land
//   the booking in a clean terminal state (we do NOT rethrow). The precise
//   failure kind is always visible per-attempt in the timeline.
export async function runBookingSaga({ event, step, attempt }: SagaContext) {
  const { bookingId, idempotencyKey, request, fail } = event.data;
  const { offerId, amountCents, currency } = request;

  // Derive a stable per-step provider key from the booking key so retries reuse
  // the same hold/charge (provider-level idempotency).
  const holdKey = `${idempotencyKey}:hold`;
  const chargeKey = `${idempotencyKey}:charge`;
  const attemptNo = attempt + 1;

  // ── 1) HOLD INVENTORY ──────────────────────────────────────────────────────
  let hold;
  try {
    hold = await step.run('hold-inventory', async () => {
      record(bookingId, 'hold_attempted', 'attempted', { offerId, attempt: attemptNo });
      try {
        const h = await inventory.hold(offerId, holdKey, fail?.hold);
        store.updateBooking(bookingId, { holdId: h.holdId });
        record(bookingId, 'hold_succeeded', 'succeeded', { holdId: h.holdId });
        return h;
      } catch (e) {
        record(bookingId, 'hold_failed', 'failed', { kind: kindOf(e), attempt: attemptNo, error: msg(e) });
        throw e;
      }
    });
  } catch (e) {
    // Quadrant: not charged, not booked. Nothing was held -> no compensation.
    await step.run('finalize-hold-failed', async () => {
      store.updateBooking(bookingId, { status: 'failed', failureReason: `hold_failed:${kindOf(e)}` });
      record(bookingId, 'booking_failed', 'info', { reason: 'hold_failed' });
    });
    return { status: 'failed', reason: 'hold_failed' };
  }

  // ── 2) CHARGE PAYMENT ──────────────────────────────────────────────────────
  let charge;
  try {
    charge = await step.run('charge-payment', async () => {
      record(bookingId, 'charge_attempted', 'attempted', { amountCents, currency, attempt: attemptNo });
      try {
        const c = await payment.charge(amountCents, currency, chargeKey, fail?.charge);
        store.updateBooking(bookingId, { chargeId: c.chargeId });
        record(bookingId, 'charge_succeeded', 'succeeded', { chargeId: c.chargeId });
        return c;
      } catch (e) {
        record(bookingId, 'charge_failed', 'failed', { kind: kindOf(e), attempt: attemptNo, error: msg(e) });
        throw e;
      }
    });
  } catch (e) {
    // Quadrant: not charged, but inventory is held -> compensate by releasing.
    await step.run('compensate-release-after-charge', async () => {
      record(bookingId, 'release_attempted', 'attempted', { holdId: hold.holdId });
      await inventory.release(hold.holdId);
      record(bookingId, 'release_succeeded', 'succeeded', { holdId: hold.holdId });
    });
    await step.run('finalize-charge-failed', async () => {
      store.updateBooking(bookingId, { status: 'failed', failureReason: `charge_failed:${kindOf(e)}` });
      record(bookingId, 'booking_failed', 'info', { reason: 'charge_failed' });
    });
    return { status: 'failed', reason: 'charge_failed' };
  }

  // ── 3) CONSUME INVENTORY ───────────────────────────────────────────────────
  try {
    await step.run('consume-inventory', async () => {
      record(bookingId, 'consume_attempted', 'attempted', { holdId: hold.holdId, attempt: attemptNo });
      try {
        await inventory.consume(hold.holdId, fail?.consume);
        record(bookingId, 'consume_succeeded', 'succeeded', { holdId: hold.holdId });
      } catch (e) {
        record(bookingId, 'consume_failed', 'failed', { kind: kindOf(e), attempt: attemptNo, error: msg(e) });
        throw e;
      }
    });
  } catch (e) {
    // Quadrant: charged but NOT booked -> refund the charge AND release the hold.
    await step.run('compensate-refund', async () => {
      record(bookingId, 'refund_attempted', 'attempted', { chargeId: charge.chargeId });
      await payment.refund(charge.chargeId);
      record(bookingId, 'refund_succeeded', 'succeeded', { chargeId: charge.chargeId });
    });
    await step.run('compensate-release-after-consume', async () => {
      record(bookingId, 'release_attempted', 'attempted', { holdId: hold.holdId });
      await inventory.release(hold.holdId);
      record(bookingId, 'release_succeeded', 'succeeded', { holdId: hold.holdId });
    });
    await step.run('finalize-consume-failed', async () => {
      store.updateBooking(bookingId, { status: 'failed', failureReason: `consume_failed:${kindOf(e)}` });
      record(bookingId, 'booking_failed', 'info', { reason: 'consume_failed' });
    });
    return { status: 'failed', reason: 'consume_failed' };
  }

  // ── SUCCESS: charged + booked ──────────────────────────────────────────────
  await step.run('finalize-confirmed', async () => {
    store.updateBooking(bookingId, { status: 'confirmed' });
    record(bookingId, 'booking_confirmed', 'info', {});
  });
  return { status: 'confirmed', bookingId };
}

export const bookingWorkflow = inngest.createFunction(
  {
    id: 'booking-saga',
    name: 'Booking saga',
    retries: 3,
    // Idempotency layer 2b (run-level): Inngest executes at most one run per
    // unique key within its dedup window, so even if two distinct events slip
    // past the send()-level `id` dedup, only one saga run executes.
    idempotency: 'event.data.idempotencyKey',
  },
  { event: 'booking/requested' },
  (ctx) => runBookingSaga(ctx as unknown as SagaContext),
);
