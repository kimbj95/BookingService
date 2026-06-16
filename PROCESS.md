# PROCESS — Design Decisions

A record of the design decisions made while building this mock BookingService, with
the rationale for each.

## Scope

Built exactly to the brief: 2 mock providers, an idempotent `POST /bookings`, the
four-quadrant failure matrix `(charged | not) × (booked | not)`, a saga over
hold/charge/consume with Inngest steps to prevent duplicate side effects, and a
`GET /bookings/:id/timeline`. Anything not listed in the brief was treated as out
of scope.

---

## 1. Response model: `202 Accepted` + poll the timeline

**Decision:** `POST /bookings` returns `202 { bookingId, status: "pending" }`
immediately; progress is observed via `GET /bookings/:id/timeline`.

**Why:** Inngest is an asynchronous workflow runtime. Returning 202 and letting the
client poll matches that model naturally and keeps the HTTP request short.

---

## 2. Idempotency: defense in depth (all layers)

**Decision:** Guarantee idempotency at every layer rather than trusting one.

| Layer | Mechanism | Where |
|---|---|---|
| 1. API | `Idempotency-Key → bookingId` map; replay returns the original booking | `store.ts` + `server.ts` |
| 2a. Event | `inngest.send({ id: idempotencyKey })` dedups duplicate sends | `server.ts` |
| 2b. Run | `idempotency: 'event.data.idempotencyKey'` in the function config | `bookingWorkflow.ts` |
| 3. Provider | derived `:hold` / `:charge` keys; providers dedup on the key | workflow + providers |
| 4. Step | `step.run` memoization — a retry never re-runs a completed step | workflow |

**Why:** Each layer covers a different duplication source — duplicate HTTP requests
(1), duplicate event sends (2a), duplicate runs slipping past send dedup (2b),
provider-call retries (3), and workflow replays (4). The brief explicitly called for
both endpoint idempotency and using Inngest steps to prevent duplicate hold/charge,
so the design leans into all of them.

**Note:** Run-level idempotency (2b) was initially missing from the function config
and was added once we confirmed the intent was "all layers, not just the API."

---

## 3. Idempotency-Key required; conflict detection

**Decisions:**
- Missing `Idempotency-Key` → `400` (not auto-generated). A client-supplied key is
  the whole contract; generating one silently would defeat it.
- Same key + **different** request body → `409 Conflict`. The key is a promise that
  "this is the same request"; a different body breaks that promise.
- Same key + same body → `200 { idempotentReplay: true }` with the original booking.

---

## 4. Failure injection via request headers, passed to the provider

**Decision:** Failure mode is supplied per request via headers and passed as an
**additive optional argument** to the relevant provider method:

```ts
// header: charge-fail: 5xx
await paymentProvider.charge(amount, currency, key, failMode);
```

**Why:** Deterministic, per-request control makes each quadrant reproducible in a
demo/test. Passing `failMode` directly keeps the wiring explicit and readable.

**Course correction (pushed back on the initial approach):** The assistant's first
implementation used a **side-channel global registry** — a `Map` keyed by the
booking's base idempotency key that the providers looked up, recovering the base key
by *parsing* it out of the per-step provider key (`${baseKey}:hold` → `baseKey`).
It kept the provider signatures byte-for-byte identical to the contract, but I
pushed back: the data flow was hidden behind a shared module plus string parsing,
making it hard to follow what would fail and when. We deleted the registry
(`failRegistry.ts`) and threaded `failMode` through the call as an explicit
argument instead. The takeaway: an additive optional parameter still honors the
interface contract, and explicit beats clever.

**Contract fidelity:** The given `InventoryProvider`/`PaymentProvider` interfaces are
unchanged — an implementing method is allowed to add *optional* parameters, so
`charge(amount, currency, key, failMode?)` still satisfies the interface.

**Header naming:** Step-scoped headers `hold-fail`, `charge-fail`, `consume-fail`.
"Inventory" spans two distinct steps (hold *and* consume), and the four-quadrant
matrix needs to target each independently. `charge-fail` is the payment step.

---

## 5. Testability refactor: `runBookingSaga`

**Decision:** Extract the saga handler into a standalone `runBookingSaga(ctx)` and
make `createFunction` a thin wrapper over it.

**Why:** Lets tests drive the saga with a fake `step` harness — no Inngest dev server
required — while the real Inngest context stays assignable to the handler's
structural `SagaContext` type.

---

## 6. Reflection

### Overall approach
I planned before diving in. Since it was my first time with Inngest, I spent an hour or two up front studying Inngest and TypeScript so I could actually evaluate the generated code instead of just accepting it. 
Throughout, I stayed in tight control: I made each design decision myself (HTTP framework, 202-vs-sync, where idempotency lives, the failure-injection mechanism, etc) and had the agent implement one piece at a time, reviewing each before moving on.

### Reviewed by hand vs trusted
I manually verified the failure scenarios as curl request/response pairs during development. Manually verified all test cases, found one missing one (concurrent POST calls) and added it. Near the end, I ran out of time and trusted the agent's test assertions without auditing each one as closely as I'd like.
Shipped knowingly unverified: the terminal failureReason reports :error instead of the precise kind (e.g. :5xx). Deferred the fix for time.

### Where the runtime doesn't help
I had to decide what to add in each step and their boundaries, compensation for each failure, and passing correct idempotency key. The agent wrote the code, but the logic was my call and I reviewed it.

### What I'd do differently
Budget more time for the end. I had to trust the agent's tests and ship the failureReason gap because I ran out of time. With more time, I'd debug the serialize-error issue properly and audit every test assertion myself instead of trusting them.