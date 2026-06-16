import type { FailDirectives } from '../types.js';

// Side-channel that lets the mock providers honor the `X-Fail-Mode` header
// WITHOUT changing the provider method signatures from the given contract.
//
// Keyed by the booking's *base* idempotency key. The workflow derives per-step
// provider keys as `${baseKey}:hold` / `${baseKey}:charge`, so a provider can
// recover the base key by stripping the trailing `:<step>` suffix.

const registry = new Map<string, FailDirectives>();

export function registerFailDirectives(baseKey: string, directives: FailDirectives): void {
  registry.set(baseKey, directives);
}

export function baseKeyOf(providerIdempotencyKey: string): string {
  const idx = providerIdempotencyKey.lastIndexOf(':');
  return idx === -1 ? providerIdempotencyKey : providerIdempotencyKey.slice(0, idx);
}

export function getDirectives(baseKey: string): FailDirectives {
  return registry.get(baseKey) ?? {};
}
