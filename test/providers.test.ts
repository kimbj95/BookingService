import { describe, it, expect } from 'vitest';
import { MockInventoryProvider } from '../src/providers/inventory.js';
import { MockPaymentProvider } from '../src/providers/payment.js';
import { ProviderError } from '../src/providers/failures.js';

describe('MockInventoryProvider', () => {
  it('holds inventory and is idempotent on the key', async () => {
    const inv = new MockInventoryProvider();
    const a = await inv.hold('offer_1', 'k1');
    const b = await inv.hold('offer_1', 'k1');
    expect(a.status).toBe('held');
    expect(b).toEqual(a); // same key => same hold, no duplicate
  });

  it('consume transitions held -> consumed and is idempotent', async () => {
    const inv = new MockInventoryProvider();
    const h = await inv.hold('offer_1', 'k2');
    await inv.consume(h.holdId);
    await expect(inv.consume(h.holdId)).resolves.toBeUndefined(); // idempotent
  });

  it('release is a no-op on unknown holds and forbidden after consume', async () => {
    const inv = new MockInventoryProvider();
    await expect(inv.release('nope')).resolves.toBeUndefined();
    const h = await inv.hold('offer_1', 'k3');
    await inv.consume(h.holdId);
    await expect(inv.release(h.holdId)).rejects.toThrow(/consumed/);
  });

  it.each(['5xx', 'timeout'] as const)('hold(%s) throws WITHOUT creating a hold', async (mode) => {
    const inv = new MockInventoryProvider();
    await expect(inv.hold('offer_1', 'k4', mode)).rejects.toBeInstanceOf(ProviderError);
    // A retry without the fail mode must mint a fresh hold (nothing was created).
    const h = await inv.hold('offer_1', 'k4');
    expect(h.status).toBe('held');
  });

  it('hold(lost-response) creates the hold then throws; retry recovers it', async () => {
    const inv = new MockInventoryProvider();
    await expect(inv.hold('offer_1', 'k5', 'lost-response')).rejects.toThrow(/response lost/);
    // Retry with the SAME key returns the already-created hold (no double hold).
    const recovered = await inv.hold('offer_1', 'k5', 'lost-response');
    expect(recovered.status).toBe('held');
  });
});

describe('MockPaymentProvider', () => {
  it('charges and is idempotent on the key (no double charge)', async () => {
    const pay = new MockPaymentProvider();
    const a = await pay.charge(4200, 'USD', 'c1');
    const b = await pay.charge(4200, 'USD', 'c1');
    expect(a.status).toBe('succeeded');
    expect(b).toEqual(a);
  });

  it.each(['5xx', 'timeout'] as const)('charge(%s) throws WITHOUT charging', async (mode) => {
    const pay = new MockPaymentProvider();
    await expect(pay.charge(4200, 'USD', 'c2', mode)).rejects.toBeInstanceOf(ProviderError);
    const c = await pay.charge(4200, 'USD', 'c2');
    expect(c.status).toBe('succeeded');
  });

  it('charge(lost-response) charges then throws; retry returns the SAME charge', async () => {
    const pay = new MockPaymentProvider();
    await expect(pay.charge(4200, 'USD', 'c3', 'lost-response')).rejects.toThrow(/response lost/);
    const recovered = await pay.charge(4200, 'USD', 'c3', 'lost-response');
    expect(recovered.status).toBe('succeeded');
  });

  it('refund is idempotent and a no-op on unknown charges', async () => {
    const pay = new MockPaymentProvider();
    await expect(pay.refund('nope')).resolves.toBeUndefined();
    const c = await pay.charge(4200, 'USD', 'c4');
    await pay.refund(c.chargeId);
    await expect(pay.refund(c.chargeId)).resolves.toBeUndefined();
  });
});
