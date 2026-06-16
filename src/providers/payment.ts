import { randomUUID } from 'node:crypto';
import type { Charge, PaymentProvider } from '../types.js';
import { baseKeyOf, getDirectives } from './failRegistry.js';

// Mock payment provider.
// Idempotency layer #3: charge() is idempotent on idempotencyKey — a repeated
// call returns the original Charge, so a retry never double-charges. This is
// what makes the ambiguous "did the charge land?" quadrant safe to retry.

export class MockPaymentProvider implements PaymentProvider {
  private byKey = new Map<string, Charge>();
  private byId = new Map<string, Charge>();

  async charge(amountCents: number, currency: string, idempotencyKey: string): Promise<Charge> {
    const existing = this.byKey.get(idempotencyKey);
    if (existing) return existing;

    const directives = getDirectives(baseKeyOf(idempotencyKey));

    // `charge:fail` => throw (caller treats as a hard failure -> compensate).
    if (directives.charge === 'fail') {
      throw new Error('payment.charge failed (injected)');
    }

    const charge: Charge = {
      chargeId: `chg_${randomUUID()}`,
      amountCents,
      currency,
      // `charge:pending` => succeed-but-ambiguous; the workflow treats non-
      // 'succeeded' as not-yet-charged and compensates by refunding (refund of a
      // pending charge is safe & idempotent in this mock).
      status: directives.charge === 'pending' ? 'pending' : 'succeeded',
      idempotencyKey,
    };
    this.byKey.set(idempotencyKey, charge);
    this.byId.set(charge.chargeId, charge);
    return charge;
  }

  async refund(chargeId: string): Promise<void> {
    const charge = this.byId.get(chargeId);
    if (!charge) return; // unknown charge => no-op (idempotent)
    // Mark as failed to represent "no longer a live charge". Idempotent.
    charge.status = 'failed';
  }
}
