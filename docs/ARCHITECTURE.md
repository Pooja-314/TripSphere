# Architecture

TripSphere is a small set of services with **one writer**: the Express API owns every write to PostgreSQL. FastAPI reads through a connection that is forced read-only (`default_transaction_read_only=on`). Redis schedules and triggers work but is never a source of truth.

```mermaid
flowchart TB
  subgraph Client
    U[Browser]
  end
  subgraph Web["apps/web (Next.js 16)"]
    UI[App Router pages<br/>TanStack Query + Zod]
    PX["/api/* and /search-api/* route handlers<br/>(same-origin reverse proxy)"]
  end
  subgraph API["apps/api (Express 5)"]
    MW[requestId · helmet · CORS · rate limit · JSON limit]
    AUTH[auth · RBAC]
    ENG[Reservation consistency engine]
    MOD[manager · support · admin modules]
    INT[integrations: payments sandbox · email · geocoding · supplier · pricing client]
  end
  subgraph Worker["apps/api worker (BullMQ)"]
    Q1[email] & Q2[refunds] & Q3[webhooks] & Q4[maintenance: expire-holds, reconcile, retry-refunds]
  end
  subgraph Search["services/search (FastAPI)"]
    SR[search · availability · ranking · recommendations · analytics]
    PR[pricing engine - Decimal]
  end
  U --> UI --> PX
  PX --> MW --> AUTH --> ENG & MOD
  ENG --> INT
  INT -->|POST /pricing/quote, /pricing/cancellation-fee| PR
  PX -->|GET| SR
  ENG -->|SELECT … FOR UPDATE| DB[(PostgreSQL 16)]
  MOD --> DB
  SR -->|read-only| DB
  ENG -->|enqueue| RD[(Redis 7)]
  Worker --> RD
  Worker --> DB
  Q3 -->|HMAC-signed POST /api/webhooks/payments| MW
  Q1 --> SMTP[Mailpit / SMTP]
```

## Service responsibilities

| Service | Owns | Does not own |
|---|---|---|
| Web | Rendering, client validation (Zod), session refresh, same-origin proxy | Any business rule (server re-validates everything) |
| API | Auth, RBAC, every write, consistency engine, payments, refunds, audit | Ranking and price computation |
| Search/pricing | Price computation, availability aggregation, ranking, recommendations, analytics | Any write |
| Worker | Async side effects: email, refund retries, webhook delivery, sweeps | Business decisions (it calls the same engine functions) |
| PostgreSQL | Truth, invariants (CHECK, unique, FK), locking | — |
| Redis | Job scheduling and delivery | Locks or state that matters for correctness |

## Why a same-origin proxy in Next.js
The refresh token lives in an `httpOnly; SameSite=Strict` cookie scoped to `/api/auth`. Serving the API through `/api/*` on the web origin keeps that cookie first-party on any host, and lets upstream URLs be runtime configuration (`API_INTERNAL_URL`, `SEARCH_INTERNAL_URL`) rather than build-time values. The search proxy forwards only `GET` on public prefixes, so `/pricing/*` and `/internal/*` stay private.

## Request lifecycle (booking)

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as Express API
  participant F as FastAPI pricing
  participant P as PostgreSQL
  B->>A: POST /api/holds (Idempotency-Key)
  A->>P: INSERT idempotency_keys (unique userId+key)
  A->>F: POST /pricing/quote (3s timeout, 2 retries)
  F->>P: read rate plan, seasons, occupancy
  F-->>A: Decimal quote + availability
  A->>P: BEGIN · SELECT room_inventory … ORDER BY date FOR UPDATE
  A->>P: UPDATE held_units += n (guarded) · INSERT hold · INSERT audit · COMMIT
  A-->>B: 201 hold (expires in 10 min)
  B->>A: POST /api/bookings {holdId, guest}
  A->>P: lock hold · INSERT reservation PENDING_PAYMENT
  B->>A: POST /api/bookings/:id/pay {paymentToken}
  A->>A: sandbox createCharge (idempotent on payment id)
  A->>A: settlePayment: re-read charge from provider (verification)
  A->>P: lock payment → reservation → hold → nights · held→booked · CONFIRMED
  A-->>B: 200 CONFIRMED
```

## Degraded modes

| Dependency down | Behaviour |
|---|---|
| FastAPI | Holds and paid cancellations return `503 UPSTREAM_UNAVAILABLE`; nothing is allocated (fail closed). `/ready` reports `pricing: down`. |
| Redis | Bookings keep working. API runs hold-expiry, refund-retry and payment-reconcile sweeps in-process; emails are sent inline. `/ready` reports `redis: disabled` (verified). |
| Payment provider timeout | Payment stays `PENDING`; signed webhook or reconciler settles it. Never guessed as confirmed. |
| Refund provider | Exponential retries (5 attempts) then `FAILED` + dead-letter row; support can retry. Idempotent per refund id, so retries never double-refund. |
| SMTP | Email job retries; booking state is unaffected. |
