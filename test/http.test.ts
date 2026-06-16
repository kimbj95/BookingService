import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { createServer } from '../src/server.js';
import { inngest } from '../src/inngest/client.js';

// The endpoint is async (202 + poll), so we don't need a running workflow here —
// just assert the HTTP contract and idempotency behavior. Stub inngest.send so
// no dev server is required.
const sendSpy = vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] } as never);
const app = createServer();
const VALID = { offerId: 'offer_1', amountCents: 4200, currency: 'USD' };

beforeEach(() => sendSpy.mockClear());

describe('POST /bookings', () => {
  it('400 when Idempotency-Key is missing', async () => {
    const res = await request(app).post('/bookings').send(VALID);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Idempotency-Key/);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('400 on invalid body', async () => {
    const res = await request(app)
      .post('/bookings')
      .set('Idempotency-Key', 'k-bad-body')
      .send({ offerId: '', amountCents: -1, currency: 'US' });
    expect(res.status).toBe(400);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('400 on an invalid fail header value', async () => {
    const res = await request(app)
      .post('/bookings')
      .set('Idempotency-Key', 'k-bad-hdr')
      .set('charge-fail', 'kaboom')
      .send(VALID);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/charge-fail/);
  });

  it('202 accepts a new booking and sends exactly one event keyed by the idempotency key', async () => {
    const res = await request(app).post('/bookings').set('Idempotency-Key', 'k-new').send(VALID);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: 'pending' });
    expect(res.body.bookingId).toMatch(/^bkg_/);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0]![0]).toMatchObject({ name: 'booking/requested', id: 'k-new' });
  });

  it('parses fail headers into the event payload', async () => {
    await request(app)
      .post('/bookings')
      .set('Idempotency-Key', 'k-fail')
      .set('consume-fail', '5xx')
      .send(VALID);
    expect(sendSpy.mock.calls[0]![0]).toMatchObject({ data: { fail: { consume: '5xx' } } });
  });

  it('200 replay: same key returns the original booking and does NOT start a second run', async () => {
    const first = await request(app).post('/bookings').set('Idempotency-Key', 'k-replay').send(VALID);
    sendSpy.mockClear();
    const second = await request(app).post('/bookings').set('Idempotency-Key', 'k-replay').send(VALID);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ bookingId: first.body.bookingId, idempotentReplay: true });
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('concurrent requests with the same key create ONE booking and send ONE event', async () => {
    // The endpoint's check->create->link critical section is synchronous (no
    // await between the dedup check and the link), so on Node's single thread the
    // first request claims the key atomically and the rest replay it.
    const fire = () => request(app).post('/bookings').set('Idempotency-Key', 'k-race').send(VALID);
    const responses = await Promise.all([fire(), fire(), fire(), fire(), fire()]);

    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 200, 200, 200, 202]); // exactly one accepted, rest replayed

    const ids = new Set(responses.map((r) => r.body.bookingId));
    expect(ids.size).toBe(1); // all point at the same booking

    expect(sendSpy).toHaveBeenCalledTimes(1); // workflow started exactly once
  });

  it('409 when the same key is reused with a different body', async () => {
    await request(app).post('/bookings').set('Idempotency-Key', 'k-conflict').send(VALID);
    const res = await request(app)
      .post('/bookings')
      .set('Idempotency-Key', 'k-conflict')
      .send({ ...VALID, amountCents: 999 });
    expect(res.status).toBe(409);
  });
});

describe('GET /bookings/:id/timeline', () => {
  it('404 for an unknown booking', async () => {
    const res = await request(app).get('/bookings/bkg_nope/timeline');
    expect(res.status).toBe(404);
  });

  it('200 returns the booking summary and timeline array', async () => {
    const created = await request(app).post('/bookings').set('Idempotency-Key', 'k-timeline').send(VALID);
    const res = await request(app).get(`/bookings/${created.body.bookingId}/timeline`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ bookingId: created.body.bookingId, status: 'pending' });
    expect(Array.isArray(res.body.timeline)).toBe(true);
  });
});
