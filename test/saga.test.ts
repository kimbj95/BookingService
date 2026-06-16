import { describe, it, expect } from 'vitest';
import { driveSaga, count } from './harness.js';

// Each case maps to a quadrant of the (charged | not) x (booked | not) matrix.
describe('booking saga — four-quadrant failure matrix', () => {
  it('A. happy path -> confirmed (charged + booked)', async () => {
    const { result, booking, types } = await driveSaga();
    expect(result).toMatchObject({ status: 'confirmed' });
    expect(booking.status).toBe('confirmed');
    expect(booking.holdId).toBeDefined();
    expect(booking.chargeId).toBeDefined();
    expect(types).toEqual([
      'hold_attempted',
      'hold_succeeded',
      'charge_attempted',
      'charge_succeeded',
      'consume_attempted',
      'consume_succeeded',
      'booking_confirmed',
    ]);
  });

  it('B. charge lost-response -> recovers to confirmed, charged exactly once', async () => {
    const { result, booking, types } = await driveSaga({ fail: { charge: 'lost-response' } });
    expect(result).toMatchObject({ status: 'confirmed' });
    expect(booking.status).toBe('confirmed');
    expect(booking.chargeId).toBeDefined();
    // The charge failed once (lost response) then a retry recovered it: there is
    // exactly ONE successful charge -> no double charge.
    expect(count(types, 'charge_failed')).toBe(1);
    expect(count(types, 'charge_succeeded')).toBe(1);
  });

  it('C. charge 5xx -> failed, hold released (not charged, not booked)', async () => {
    const { result, booking, types } = await driveSaga({ fail: { charge: '5xx' } });
    expect(result).toMatchObject({ status: 'failed', reason: 'charge_failed' });
    expect(booking.status).toBe('failed');
    expect(booking.failureReason).toBe('charge_failed:5xx');
    expect(types).toContain('release_succeeded'); // hold compensated
    expect(types).not.toContain('consume_succeeded'); // never booked
    expect(count(types, 'charge_failed')).toBe(4); // 1 + 3 retries exhausted
  });

  it('D. hold timeout -> failed, nothing to compensate', async () => {
    const { result, booking, types } = await driveSaga({ fail: { hold: 'timeout' } });
    expect(result).toMatchObject({ status: 'failed', reason: 'hold_failed' });
    expect(booking.failureReason).toBe('hold_failed:timeout');
    expect(types).not.toContain('charge_attempted');
    expect(types).not.toContain('release_succeeded');
    expect(count(types, 'hold_failed')).toBe(4);
  });

  it('E. consume 5xx -> failed, charge refunded AND hold released', async () => {
    const { result, booking, types } = await driveSaga({ fail: { consume: '5xx' } });
    expect(result).toMatchObject({ status: 'failed', reason: 'consume_failed' });
    expect(booking.failureReason).toBe('consume_failed:5xx');
    // charged-but-not-booked must be fully unwound
    expect(types).toContain('charge_succeeded');
    expect(types).toContain('refund_succeeded');
    expect(types).toContain('release_succeeded');
    expect(count(types, 'consume_failed')).toBe(4);
  });
});
