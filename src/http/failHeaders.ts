import type { Request } from 'express';
import type { FailDirectives, FailMode, FailStep } from '../types.js';

const VALID_MODES: readonly FailMode[] = ['5xx', 'timeout', 'lost-response'];
const STEPS: ReadonlyArray<[FailStep, string]> = [
  ['hold', 'hold-fail'],
  ['charge', 'charge-fail'],
  ['consume', 'consume-fail'],
];

export class FailHeaderError extends Error {}

// Parse the demo failure-injection headers (`hold-fail`, `charge-fail`,
// `consume-fail`) into typed directives. Throws FailHeaderError on a bad value.
export function parseFailHeaders(req: Request): FailDirectives {
  const out: FailDirectives = {};
  for (const [step, header] of STEPS) {
    const raw = req.header(header);
    if (raw === undefined) continue;
    const value = raw.trim().toLowerCase();
    if (!VALID_MODES.includes(value as FailMode)) {
      throw new FailHeaderError(
        `invalid '${header}' value '${raw}'; expected one of ${VALID_MODES.join(', ')}`,
      );
    }
    out[step] = value as FailMode;
  }
  return out;
}
