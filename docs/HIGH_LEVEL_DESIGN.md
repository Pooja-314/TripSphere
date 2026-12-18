# High-Level Design

## Domain model

```mermaid
flowchart LR
  Property --> RoomType --> RoomInventory["RoomInventory<br/>(one row per room type per night)"]
  RoomType --> RatePlan
  Property --> SeasonalRate
  User --> InventoryHold --> Reservation --> Payment --> Refund
  RatePlan --> InventoryHold
  Reservation --> AuditLog
  User --> Notification
```

## Booking lifecycle

```mermaid
stateDiagram-v2
  [*] --> HoldActive: POST /holds (units held)
  HoldActive --> HoldReleased: DELETE /holds (units freed)
  HoldActive --> HoldExpired: sweeper after TTL (units freed)
  HoldActive --> PendingPayment: POST /bookings
  PendingPayment --> PendingPayment: payment declined (attempt < 3)
  PendingPayment --> PaymentFailed: 3rd decline (hold released)
  PendingPayment --> Confirmed: payment verified (held → booked)
  PendingPayment --> Expired: hold expired before payment
  Expired --> Confirmed: late payment AND rooms still free
  Expired --> Expired: late payment, rooms resold → full refund
  PendingPayment --> Cancelled: user cancels (hold released)
  Confirmed --> Cancelled: cancel (booked units restored, refund per policy)
  Confirmed --> [*]
  Cancelled --> [*]
```

## Inventory holds

```mermaid
sequenceDiagram
  participant T as Traveler
  participant API
  participant DB as PostgreSQL
  participant SW as Sweeper (worker or in-process)
  T->>API: create hold (2 nights, 1 room)
  API->>DB: lock nights · held_units += 1 · hold ACTIVE expires_at = now+600s
  Note over T,API: countdown shown in checkout
  alt pays in time
    T->>API: pay → verified
    API->>DB: held_units -= 1, booked_units += 1, hold CONVERTED
  else abandons
    SW->>DB: SELECT due holds · per hold: lock reservation → hold (SKIP LOCKED) → nights
    SW->>DB: held_units -= 1 · hold EXPIRED · reservation EXPIRED
  end
```

## Payment workflow

```mermaid
sequenceDiagram
  participant API
  participant PSP as Sandbox provider (simulated)
  participant W as Worker
  API->>API: INSERT payment PENDING
  API->>PSP: createCharge(amount, token, idempotencyKey = payment.id)
  PSP->>PSP: persist charge, enqueue webhook
  alt response received
    PSP-->>API: charge
    API->>PSP: getCharge(id)  (verification)
    API->>API: settlePayment (locks, state transition)
  else timeout (tok_timeout)
    PSP--xAPI: ProviderTimeout → 202 PENDING
    W->>API: POST /api/webhooks/payments (HMAC t=…,v1=…)
    API->>API: dedupe by event id, re-read charge, settlePayment
    Note over API: reconciler also settles PENDING payments older than 2 min
  end
```

## Cancellation and refunds
1. Fee preview: `POST /bookings/:id/cancellation-quote` → FastAPI computes the fee against the property's **local** check-in time.
2. Cancel transaction: lock reservation → hold → nights; restore booked units; mark `CANCELLED`; create `Refund(PENDING)` if refund > 0.
3. `processRefund` claims the refund with `FOR UPDATE SKIP LOCKED`, calls the provider with the refund id as idempotency key, marks `SUCCEEDED` and the payment `REFUNDED`/`PARTIALLY_REFUNDED`. Failures back off exponentially; after 5 attempts → `FAILED` + `failed_jobs`.

## Search and ranking
FastAPI loads candidate properties, room types, rate plans, inventory nights and seasons in four set-based queries, prices every rate plan with the same engine used for checkout, filters by availability/capacity/price, then scores:

`score = 0.35·rating/5 + 0.25·price_rank + 0.15·log-popularity + 0.15·reviews/(reviews+50) + 0.10·availability`

Each result carries `score_breakdown` so ranking is explainable. Assumptions are in [TECHNICAL_DECISIONS.md](TECHNICAL_DECISIONS.md#ranking).

## Scalability and reliability
- API and FastAPI are stateless; scale horizontally behind a proxy. The rate limiter's in-memory store is the one per-instance component (documented shortcut; swap for a Redis store at >1 replica).
- Locks are row-level and scoped to one room type's nights, so unrelated bookings never contend.
- Sweepers use `SKIP LOCKED` and are safe to run on many workers.
- PostgreSQL is the bottleneck by design (single writer of truth). Read traffic (search) can move to a replica by pointing FastAPI's `DATABASE_URL` at it.
