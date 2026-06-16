import { randomUUID } from 'node:crypto';
import type { Hold, InventoryProvider } from '../types.js';
import { baseKeyOf, getDirectives } from './failRegistry.js';

// Mock inventory provider.
// Idempotency layer #3: hold() is idempotent on idempotencyKey — a repeated
// call with the same key returns the same Hold instead of creating a new one.

const HOLD_TTL_MS = 15 * 60 * 1000;

export class MockInventoryProvider implements InventoryProvider {
  private byKey = new Map<string, Hold>();
  private byId = new Map<string, Hold>();
  // Remember which base key minted each hold so consume() can resolve directives.
  private baseKeyByHoldId = new Map<string, string>();

  async hold(offerId: string, idempotencyKey: string): Promise<Hold> {
    // Dedup: same key => same hold.
    const existing = this.byKey.get(idempotencyKey);
    if (existing) return existing;

    const directives = getDirectives(baseKeyOf(idempotencyKey));
    if (directives.hold === 'fail') {
      throw new Error(`inventory.hold failed (injected) for offer ${offerId}`);
    }

    const hold: Hold = {
      holdId: `hold_${randomUUID()}`,
      offerId,
      status: 'held',
      expiresAt: new Date(Date.now() + HOLD_TTL_MS).toISOString(),
    };
    this.byKey.set(idempotencyKey, hold);
    this.byId.set(hold.holdId, hold);
    this.baseKeyByHoldId.set(hold.holdId, baseKeyOf(idempotencyKey));
    return hold;
  }

  async release(holdId: string): Promise<void> {
    const hold = this.byId.get(holdId);
    if (!hold) return; // releasing an unknown/already-gone hold is a no-op (idempotent)
    if (hold.status === 'consumed') {
      throw new Error(`cannot release consumed hold ${holdId}`);
    }
    hold.status = 'released';
  }

  async consume(holdId: string): Promise<void> {
    const hold = this.byId.get(holdId);
    if (!hold) throw new Error(`unknown hold ${holdId}`);
    if (hold.status === 'consumed') return; // already consumed => idempotent success
    if (hold.status === 'released') {
      throw new Error(`cannot consume released hold ${holdId}`);
    }

    const baseKey = this.baseKeyByHoldId.get(holdId);
    const directives = baseKey ? getDirectives(baseKey) : {};
    if (directives.consume === 'fail') {
      throw new Error(`inventory.consume failed (injected) for hold ${holdId}`);
    }

    hold.status = 'consumed';
  }
}
