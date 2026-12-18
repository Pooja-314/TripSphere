# Low-Level Design

## Express API modules (`apps/api/src`)

| File | Responsibility |
|---|---|
| `config.ts` | Zod-validated environment; the process refuses to start on missing/short secrets |
| `db.ts` | Prisma client over `@prisma/adapter-pg`; Decimal JSON serialisation (≥ 2 dp strings) |
| `app.ts` | Middleware order: request id → pino-http → helmet → CORS → **raw webhook route** → JSON (100 kb) → cookies → rate limit → routes → 404 → error handler |
| `middleware/auth.ts` | JWT (HS256 only) verification + DB check of `isActive`/role on every request; `requireRole` |
| `middleware/idempotency.ts` | Inserts `(userId, key, requestHash)` **before** the handler; replays stored response; 409 in-flight; 422 on body mismatch; deletes key on 5xx |
| `middleware/errors.ts` | Maps AppError / ZodError / Prisma P2002/P2025 / bad JSON to `{error:{code,message,details,requestId}}` |
| `modules/auth.ts` | register, login, refresh (rotation + family revocation), logout, me, change-password |
| `modules/bookings.ts` | public property detail & calendar; holds; reservations; pay; cancellation quote; cancel; itinerary.ics; notifications; recommendations |
| `modules/manager.ts` | properties, room types (+inventory generation), inventory read/bulk set, rate plans, seasons, reservations, analytics |
| `modules/support.ts` | lookup, verify, assisted cancel, refunds, refund retry |
| `modules/admin.ts` | users/roles, properties, reservations, payments, refunds, analytics, audit logs, failed jobs, supplier sync |
| `services/reservations.ts` | **Consistency engine** (below) |
| `integrations/*` | payments sandbox, email, geocoding, supplier feed, pricing client |
| `queues.ts`, `worker.ts` | BullMQ queues, schedulers, workers, dead-lettering |

## Consistency engine primitives

```ts
lockNights(tx, roomTypeId, checkIn, checkOut)
  // SELECT … FROM room_inventory WHERE room_type_id=$1 AND date >= $2 AND date < $3 ORDER BY date FOR UPDATE
  // throws 409 NOT_AVAILABLE unless one row exists for every night

adjustNights(tx, roomTypeId, checkIn, checkOut, dHeld, dBooked)
  // UPDATE … SET held_units = held_units + dHeld, booked_units = booked_units + dBooked
  // WHERE … AND held_units + dHeld >= 0 AND booked_units + dBooked >= 0
  //       AND held_units + booked_units + dHeld + dBooked <= total_units
  // throws 409 SOLD_OUT unless rowcount == nights   (all-or-nothing across nights)
```

Why both: `FOR UPDATE ORDER BY date` gives a deterministic lock order (no deadlocks between overlapping stays); the guarded `UPDATE` re-checks capacity atomically; the `inv_no_oversell` CHECK constraint is the last line of defence even against a buggy future code path or manual SQL.

### Lock order (all paths)
`payment → reservation → hold → inventory nights (date ASC)`. The sweeper takes `reservation → hold (SKIP LOCKED)`; in the rare interleaving where a reservation is created between its scan and lock, PostgreSQL's deadlock detector aborts one side and the sweeper simply retries next cycle (logged, tested under concurrency).

### `settlePayment(paymentId)` decision table

| Provider charge | Reservation | Hold | Outcome |
|---|---|---|---|
| failed | PENDING_PAYMENT | ACTIVE | payment FAILED, attempts+1; 3rd failure → PAYMENT_FAILED + hold RELEASED |
| succeeded, amount/currency ≠ reservation | any | any | payment FAILED `amount_mismatch`, charge refunded |
| succeeded | PENDING_PAYMENT | ACTIVE | held → booked, hold CONVERTED, CONFIRMED |
| succeeded | PENDING/EXPIRED | EXPIRED | rooms still free → book directly, CONFIRMED; else EXPIRED + full Refund |
| succeeded | CONFIRMED/CANCELLED/FAILED | — | duplicate charge: payment FAILED `duplicate_charge_refunded`, charge refunded |
| payment already not PENDING | — | — | no-op (idempotent; duplicate webhooks land here) |

### Cancellation fee rules (FastAPI `pricing.cancellation_fee`)
Deadline = check-in date at the property's `check_in_time` in its IANA timezone, converted to UTC.

| Policy | ≥ 7 days | 24 h – 7 days | < 24 h | after check-in |
|---|---|---|---|---|
| FLEXIBLE | 0 | 0 | first night (incl. tax) | 100 % |
| MODERATE | 0 | 50 % | 100 % | 100 % |
| NON_REFUNDABLE | 100 % | 100 % | 100 % | 100 % |

Property managers cancelling their own guests' bookings always refund 100 %; support/admin may waive the fee (audited).

## Pricing engine (`services/search/app/pricing.py`)

Per night, all `Decimal`, each line rounded `ROUND_HALF_UP` to paise:

```
room_rate = base_rate × seasonal_multiplier × occupancy_factor
gross     = room_rate × units + extra_guest_fee × extra_guests
net       = gross × (1 − plan_discount%) × (1 − long_stay%)      # long stay: 10 % from 7 nights
tax       = net × GST(net / units)                                # ≤ ₹7,500 per room-night 5 %, else 18 %
total     = Σ(net + tax)                                          # breakdown always sums exactly
```

Occupancy factor from `(held+booked)/total` for that night: ≥ 0.90 → 1.20, ≥ 0.75 → 1.10, ≥ 0.30 → 1.00, else 0.95. Overlapping seasons: highest multiplier wins. Floats are rejected (`money(0.1)` raises).

## Frontend (`apps/web`)

| Path | Purpose |
|---|---|
| `lib/api.ts` | fetch wrapper: in-memory access token, single-flight refresh on 401, typed `ApiError` |
| `lib/auth.tsx` | session restore on load via refresh cookie, login/register/logout |
| `lib/schemas.ts` | Zod schemas mirroring server rules + response parsing for search |
| `lib/proxy.ts` | same-origin reverse proxy used by `app/api/[...path]` and `app/search-api/[...path]` |
| `app/*` | home, search, property, checkout, bookings, notifications, profile, manager, support, admin, login, register |
| `components/*` | UI kit, header, role guard (UX only), search form, generated property art |

Checkout uses a stable idempotency key per submit, polls the booking after a `202` (provider timeout) until the webhook settles it, and shows a live hold countdown (`role="timer"`).

## FastAPI endpoints

| Endpoint | Auth | Notes |
|---|---|---|
| `GET /search` | public | Pydantic query model; validates dates (≤ 30 nights, not past), guests, sort enum |
| `GET /properties/{id}/availability` | public | per room type: available units, priced rate plans or capacity error |
| `GET /recommendations` | public | content-based similar properties |
| `GET /analytics/destinations` | public | per-city counts, from-rate, rating, 30-day bookings |
| `POST /pricing/quote` | `X-Internal-Key` | authoritative quote used to create holds |
| `POST /pricing/cancellation-fee` | `X-Internal-Key` | timezone-aware fee |
| `GET /internal/recommendations/users/{id}` | `X-Internal-Key` | personalised (past cities + amenity overlap) |
| `GET /internal/analytics/properties/{id}` | `X-Internal-Key` | occupancy, ADR, RevPAR |
| `GET /health`, `GET /ready` | public | readiness checks the DB |
