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
// Driven by the `X-Fail-Mode` request header. Comma-separated directives of the
// form `<step>:<mode>`, e.g. "charge:fail" or "hold:fail,charge:pending".
// Carried through the Inngest event into the workflow, then looked up by the
// mock providers via a side-channel registry so the provider signatures above
// stay exactly as specified by the contract.

export type FailStep = 'hold' | 'charge' | 'consume';
export type FailMode = 'fail' | 'pending';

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
