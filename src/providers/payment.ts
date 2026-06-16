import { randomUUID } from 'node:crypto';
import type { Charge, FailMode, PaymentProvider } from '../types.js';
import { ProviderError, applyPreEffectFailure } from './failures.js';

// Mock payment provider.
// Idempotency: charge() is idempotent on idempotencyKey — a repeated call
// returns the original Charge, so a retry never double-charges. This is what
// makes recovery from `lost-response` safe.

export class MockPaymentProvider implements PaymentProvider {
  private byKey = new Map<string, Charge>();
  private byId = new Map<string, Charge>();

  // `failMode` is an additive optional arg for demo failure injection; the
  // method still satisfies PaymentProvider.charge.
  async charge(
    amountCents: number,
    currency: string,
    idempotencyKey: string,
    failMode?: FailMode,
  ): Promise<Charge> {
    const existing = this.byKey.get(idempotencyKey);
    if (existing) return existing; // dedup => retry returns original, no double charge

    // 5xx / timeout: fail before any money moves.
    applyPreEffectFailure('payment.charge', failMode);

    const charge: Charge = {
      chargeId: `chg_${randomUUID()}`,
      amountCents,
      currency,
      status: 'succeeded',
      idempotencyKey,
    };
    this.byKey.set(idempotencyKey, charge);
    this.byId.set(charge.chargeId, charge);

    // lost-response: the charge succeeded above, but the caller never sees it.
    if (failMode === 'lost-response') {
      throw new ProviderError('lost-response', 'payment.charge: response lost after charge succeeded');
    }
    return charge;
  }

  async refund(chargeId: string): Promise<void> {
    const charge = this.byId.get(chargeId);
    if (!charge) return; // unknown charge => no-op (idempotent)
    charge.status = 'failed'; // represents "no longer a live charge"; idempotent
  }
}
