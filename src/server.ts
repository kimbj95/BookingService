import { randomUUID } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { serve } from 'inngest/express';
import { inngest } from './inngest/client.js';
import { bookingWorkflow } from './inngest/bookingWorkflow.js';
import { store, nowIso } from './store.js';
import { parseFailHeaders, FailHeaderError } from './http/failHeaders.js';
import type { Booking, BookingRequest } from './types.js';

export function createServer() {
  const app = express();
  app.use(express.json());

  // Inngest serve endpoint — the dev server / platform invokes functions here.
  app.use('/api/inngest', serve({ client: inngest, functions: [bookingWorkflow] }));

  // ── POST /bookings ─────────────────────────────────────────────────────────
  app.post('/bookings', async (req: Request, res: Response) => {
    // (1) Idempotency-Key is required.
    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey) {
      return res.status(400).json({ error: 'missing required header: Idempotency-Key' });
    }

    // (2) Validate body.
    const parsed = parseBookingRequest(req.body);
    if ('error' in parsed) {
      return res.status(400).json({ error: parsed.error });
    }
    const request = parsed.value;

    // Parse demo failure-injection headers.
    let fail;
    try {
      fail = parseFailHeaders(req);
    } catch (e) {
      if (e instanceof FailHeaderError) return res.status(400).json({ error: e.message });
      throw e;
    }

    // (3) Idempotency layer 1 (API): replay of a known key returns the original
    //     booking and does NOT start a second workflow.
    const existingId = store.getBookingIdByKey(idempotencyKey);
    if (existingId) {
      const existing = store.getBooking(existingId)!;
      // Same key + different body => conflict.
      if (!sameRequest(existing.request, request)) {
        return res.status(409).json({
          error: 'Idempotency-Key reused with a different request body',
          bookingId: existing.id,
        });
      }
      return res.status(200).json({
        bookingId: existing.id,
        status: existing.status,
        idempotentReplay: true,
      });
    }

    // (4) Create the booking and link the key.
    const now = nowIso();
    const booking: Booking = {
      id: `bkg_${randomUUID()}`,
      idempotencyKey,
      request,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };
    store.createBooking(booking);
    store.linkKeyToBooking(idempotencyKey, booking.id);

    // (5) Idempotency layer 2a (event): `id` dedups duplicate sends so the same
    //     key never enqueues two events.
    await inngest.send({
      name: 'booking/requested',
      id: idempotencyKey,
      data: { bookingId: booking.id, idempotencyKey, request, fail },
    });

    return res.status(202).json({ bookingId: booking.id, status: booking.status });
  });

  // ── GET /bookings/:id/timeline ───────────────────────────────────────────────
  app.get('/bookings/:id/timeline', (req: Request, res: Response) => {
    const id = req.params.id ?? '';
    const booking = store.getBooking(id);
    if (!booking) {
      return res.status(404).json({ error: `unknown booking ${id}` });
    }
    return res.status(200).json({
      bookingId: booking.id,
      status: booking.status,
      holdId: booking.holdId,
      chargeId: booking.chargeId,
      failureReason: booking.failureReason,
      timeline: store.getTimeline(booking.id) ?? [],
    });
  });

  return app;
}

// ── helpers ───────────────────────────────────────────────────────────────────

function parseBookingRequest(body: unknown): { value: BookingRequest } | { error: string } {
  if (typeof body !== 'object' || body === null) {
    return { error: 'request body must be a JSON object' };
  }
  const { offerId, amountCents, currency } = body as Record<string, unknown>;
  if (typeof offerId !== 'string' || offerId.length === 0) {
    return { error: 'offerId must be a non-empty string' };
  }
  if (typeof amountCents !== 'number' || !Number.isInteger(amountCents) || amountCents <= 0) {
    return { error: 'amountCents must be a positive integer' };
  }
  if (typeof currency !== 'string' || currency.length !== 3) {
    return { error: 'currency must be a 3-letter code' };
  }
  return { value: { offerId, amountCents, currency: currency.toUpperCase() } };
}

function sameRequest(a: BookingRequest, b: BookingRequest): boolean {
  return a.offerId === b.offerId && a.amountCents === b.amountCents && a.currency === b.currency;
}
