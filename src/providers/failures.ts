import type { FailMode } from '../types.js';

export class ProviderError extends Error {
  constructor(
    public readonly kind: FailMode,
    message: string,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

// Throw for the pre-effect failure modes (no state was mutated). Returns true
// for `lost-response`, signalling the caller should mutate state first and then
// throw — so a later retry can recover the persisted record idempotently.
export function applyPreEffectFailure(op: string, mode: FailMode | undefined): void {
  if (mode === '5xx') {
    throw new ProviderError('5xx', `${op}: transient 5xx from provider`);
  }
  if (mode === 'timeout') {
    throw new ProviderError('timeout', `${op}: request timed out`);
  }
}
