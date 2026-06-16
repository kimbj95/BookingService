# BookingService

A small mock **BookingService** built on **TypeScript** + **Inngest** (workflow runtime).

It exposes an idempotent `POST /bookings` that runs a **saga** — *hold inventory →
charge payment → consume inventory* — with full compensation across the
four-quadrant failure matrix `(charged | not) × (booked | not)`, plus a
`GET /bookings/:id/timeline` to trace exactly what happened.

## Layout

| File | Responsibility |
|---|---|
| [src/types.ts](src/types.ts) | Provider contracts (given), domain types, fail-mode types |
| [src/store.ts](src/store.ts) | In-memory store: bookings, timelines, idempotency index |
| [src/providers/inventory.ts](src/providers/inventory.ts) | Mock `InventoryProvider` (idempotent on key) |
| [src/providers/payment.ts](src/providers/payment.ts) | Mock `PaymentProvider` (idempotent on key) |
| [src/providers/failures.ts](src/providers/failures.ts) | Failure-injection helpers (`5xx` / `timeout` / `lost-response`) |
| [src/inngest/bookingWorkflow.ts](src/inngest/bookingWorkflow.ts) | The saga function + compensation |
| [src/http/failHeaders.ts](src/http/failHeaders.ts) | Parse the demo `*-fail` headers |
| [src/server.ts](src/server.ts) | Express app: `POST /bookings`, `GET /bookings/:id/timeline` |
| [src/index.ts](src/index.ts) | Bootstrap |

## Run

```bash
npm install
npm start                 # app on http://localhost:3000
npm run inngest           # Inngest dev server (separate terminal), wired to /api/inngest
```

Then create a booking and watch it progress via the timeline.

## API

### `POST /bookings`
Headers: `Idempotency-Key` (**required**). Optional demo failure injection:
`hold-fail`, `charge-fail`, `consume-fail`, each one of `5xx | timeout | lost-response`.

Body: `{ "offerId": string, "amountCents": int>0, "currency": "XXX" }`

Responses:
- `202 { bookingId, status: "pending" }` — accepted, saga running.
- `200 { bookingId, status, idempotentReplay: true }` — known key, no new run.
- `409` — same key reused with a different body.
- `400` — missing key / invalid body / invalid fail header.

### `GET /bookings/:id/timeline`
`200 { bookingId, status, holdId?, chargeId?, failureReason?, timeline: [...] }`
or `404` if unknown. Each timeline entry records hold/charge/consume attempts &
results plus any compensations (`release_*`, `refund_*`).

## Idempotency (defense in depth)

| Layer | Mechanism | Where |
|---|---|---|
| 1. API | `Idempotency-Key → bookingId` map; replay returns the original booking | [store.ts](src/store.ts) + [server.ts](src/server.ts) |
| 2a. Event | `inngest.send({ id: idempotencyKey })` dedups duplicate sends | [server.ts](src/server.ts) |
| 2b. Run | `idempotency: 'event.data.idempotencyKey'` in function config | [bookingWorkflow.ts](src/inngest/bookingWorkflow.ts) |
| 3. Provider | derived `:hold` / `:charge` keys; providers dedup on key | workflow + providers |
| 4. Step | `step.run` memoization — a retry never re-runs a completed step | workflow |

## Failure handling — the four quadrants

The saga uses `retries: 3`. When a step exhausts its retries, `step.run` rejects
into the function body; we catch it, run the compensating action(s) for that
quadrant, and land the booking in a clean terminal state.

| Injection | Outcome | Quadrant |
|---|---|---|
| *(none)* | `confirmed` | charged + booked |
| `charge-fail: lost-response` | `confirmed` (retry dedups → **single charge**) | charged + booked |
| `hold-fail: 5xx`/`timeout` | `failed` (nothing to undo) | not charged + not booked |
| `charge-fail: 5xx`/`timeout` | `failed` + **release hold** | not charged + not booked |
| `consume-fail: 5xx`/`timeout` | `failed` + **refund charge + release hold** | charged→refunded + not booked |

The `lost-response` mode is the interesting one: the side effect *does* happen but
the caller never sees the response. On the next retry the provider returns the
original record (deduped on the idempotency key), proving we never double-charge
or double-hold.

### Example

```bash
curl -X POST http://localhost:3000/bookings \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: bk-1' \
  -H 'consume-fail: 5xx' \
  -d '{"offerId":"offer_1","amountCents":4200,"currency":"USD"}'
# -> 202 { "bookingId": "bkg_…", "status": "pending" }

curl http://localhost:3000/bookings/bkg_…/timeline
# -> status "failed", timeline shows hold+charge succeeded, consume failed,
#    then refund_succeeded + release_succeeded (charged-but-not-booked, compensated)
```
