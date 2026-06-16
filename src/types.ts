// ── Provider contracts (given, do not change) ───────────────────────────────

export type Hold = {
  holdId: string;
  offerId: string;
  status: 'held' | 'released' | 'consumed';
  expiresAt: string;
};

export interface InventoryProvider {
  hold(offerId: string, idempotencyKey: string): Promise<Hold>;
  release(holdId: string): Promise<void>;
  consume(holdId: string): Promise<void>;
}

export type Charge = {
  chargeId: string;
  amountCents: number;
  currency: string;
  status: 'succeeded' | 'failed' | 'pending';
  idempotencyKey: string;
};

export interface PaymentProvider {
  charge(amountCents: number, currency: string, idempotencyKey: string): Promise<Charge>;
  refund(chargeId: string): Promise<void>;
}

// ── Failure injection (demo only) ───────────────────────────────────────────
// Driven by step-scoped request headers: `hold-fail`, `charge-fail`,
// `consume-fail`. Each value is one of the FailModes below. The mode is carried
// through the Inngest event and passed as an extra optional argument to the
// matching provider call. The optional param is additive, so the provider
// classes still satisfy the given interface signatures.
//
//   '5xx'           transient server error — throws, NO side effect happened.
//   'timeout'       request times out      — throws, NO side effect happened.
//   'lost-response' the side effect DID happen, but the caller never saw the
//                   response (throws AFTER mutating state). A retry with the
//                   same idempotency key returns the original record — proving
//                   we never double-hold / double-charge.

export type FailStep = 'hold' | 'charge' | 'consume';
export type FailMode = '5xx' | 'timeout' | 'lost-response';

export type FailDirectives = Partial<Record<FailStep, FailMode>>;

// ── Domain ──────────────────────────────────────────────────────────────────

export type BookingRequest = {
  offerId: string;
  amountCents: number;
  currency: string;
};

export type BookingStatus =
  | 'pending'
  | 'confirmed'
  | 'failed';

export type Booking = {
  id: string;
  idempotencyKey: string;
  request: BookingRequest;
  status: BookingStatus;
  holdId?: string;
  chargeId?: string;
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
};

export type TimelineEvent = {
  ts: string;
  // e.g. hold_attempted, hold_succeeded, charge_failed, refund_succeeded ...
  type: string;
  status: 'attempted' | 'succeeded' | 'failed' | 'info';
  data?: Record<string, unknown>;
};

// Payload of the `booking/requested` Inngest event.
export type BookingRequestedEvent = {
  name: 'booking/requested';
  data: {
    bookingId: string;
    idempotencyKey: string;
    request: BookingRequest;
    fail: FailDirectives;
  };
};
