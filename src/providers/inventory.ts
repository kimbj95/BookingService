import { randomUUID } from 'node:crypto';
import type { FailMode, Hold, InventoryProvider } from '../types.js';
import { ProviderError, applyPreEffectFailure } from './failures.js';

// Mock inventory provider.
// Idempotency: hold() is idempotent on idempotencyKey — a repeated call with the
// same key returns the same Hold instead of creating a new one. This is what
// makes a retry after `lost-response` safe (no double-hold).

const HOLD_TTL_MS = 15 * 60 * 1000;

export class MockInventoryProvider implements InventoryProvider {
  private byKey = new Map<string, Hold>();
  private byId = new Map<string, Hold>();

  // `failMode` is an additive optional arg used only for demo failure injection;
  // the method still satisfies InventoryProvider.hold.
  async hold(offerId: string, idempotencyKey: string, failMode?: FailMode): Promise<Hold> {
    // Dedup first: a retry with the same key returns the original hold and never
    // re-applies the injected failure.
    const existing = this.byKey.get(idempotencyKey);
    if (existing) return existing;

    // 5xx / timeout: fail before creating anything.
    applyPreEffectFailure('inventory.hold', failMode);

    const hold: Hold = {
      holdId: `hold_${randomUUID()}`,
      offerId,
      status: 'held',
      expiresAt: new Date(Date.now() + HOLD_TTL_MS).toISOString(),
    };
    this.byKey.set(idempotencyKey, hold);
    this.byId.set(hold.holdId, hold);

    // lost-response: the hold WAS created above, but the caller never sees it.
    if (failMode === 'lost-response') {
      throw new ProviderError('lost-response', 'inventory.hold: response lost after hold created');
    }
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

  async consume(holdId: string, failMode?: FailMode): Promise<void> {
    const hold = this.byId.get(holdId);
    if (!hold) throw new Error(`unknown hold ${holdId}`);
    if (hold.status === 'consumed') return; // already consumed => idempotent success
    if (hold.status === 'released') {
      throw new Error(`cannot consume released hold ${holdId}`);
    }

    applyPreEffectFailure('inventory.consume', failMode);

    hold.status = 'consumed';

    if (failMode === 'lost-response') {
      throw new ProviderError('lost-response', 'inventory.consume: response lost after consume');
    }
  }
}
