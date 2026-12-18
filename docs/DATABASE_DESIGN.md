# Database Design

PostgreSQL 16, schema managed by Prisma (`apps/api/prisma/schema.prisma`) with one SQL migration (`prisma/migrations/0001_init`). Rules Prisma cannot express are appended to that migration by hand. CI runs `prisma migrate diff --from-migrations … --to-schema-datamodel … --exit-code` to prove the migration and schema never drift.

## Tables

| Table | Purpose | Key constraints / indexes |
|---|---|---|
| `users` | accounts, role, active flag | unique email |
| `refresh_tokens` | hashed refresh tokens, family for reuse detection | unique `token_hash`; idx `user_id`, `family_id` |
| `properties` | hotels, timezone, check-in time, coordinates | unique `slug`, unique `external_ref`; idx `(city,status)`, `manager_id`; CHECK stars 1–5 |
| `room_types` | room categories and capacity | unique `(property_id,name)`; CHECK occupancy |
| `room_inventory` | **one row per room type per night** | unique `(room_type_id,date)`; idx `date`; CHECK `inv_units_non_negative`, **`inv_no_oversell`** |
| `rate_plans` | price, discount, meals, cancellation policy | unique `(room_type_id,code)`; CHECK amounts |
| `seasonal_rates` | date-range multipliers | idx `(property_id,start_date,end_date)`; CHECK range, multiplier > 0 |
| `inventory_holds` | expiring holds + frozen quote | idx `(status,expires_at)`, partial idx `expires_at WHERE status='ACTIVE'`; CHECK dates/guests |
| `reservations` | booking + price snapshot | unique `reference`, unique `hold_id`; idx `(user_id,created_at)`, `(property_id,check_in)`, `status`; CHECK dates/amounts |
| `payments` | attempts per reservation | unique `provider_ref`; **partial unique `reservation_id` WHERE status IN (SUCCEEDED, REFUNDED, PARTIALLY_REFUNDED)** |
| `refunds` | refund lifecycle with attempts and last error | **partial unique `reservation_id` WHERE status IN (PENDING, SUCCEEDED)** |
| `webhook_events` | received provider events | **unique `(provider,event_id)`** = duplicate webhook protection |
| `idempotency_keys` | request dedupe + stored response | **unique `(user_id,key)`** |
| `notifications` | in-app notifications | idx `(user_id,created_at)` |
| `audit_logs` | who did what, with request id | idx `(entity_type,entity_id)`, `created_at` |
| `sandbox_charges` | state of the SIMULATED payment provider | unique `idempotency_key` |
| `failed_jobs` | dead-letter queue mirrored in SQL | idx `resolved_at` |

## Money and time
- Money: `NUMERIC(12,2)`; multipliers `NUMERIC(5,3)`; percentages `NUMERIC(5,2)`. Never `float`.
- Stay dates: `DATE` (a night is a calendar date at the property). Instants: `TIMESTAMPTZ(3)`.
- Each property stores an IANA `timezone` and `check_in_time`; cancellation deadlines are computed in that zone.

## Why one row per night
Availability is a per-night quantity. A single row per `(room_type, date)` makes the invariant local (`held + booked ≤ total` on that row), lets a stay lock exactly the rows it needs, and makes manager edits ("6 rooms on 31 Dec") a single-row update. Alternatives considered are in [TECHNICAL_DECISIONS.md](TECHNICAL_DECISIONS.md).

## Transactions
All multi-row state changes run in Prisma interactive transactions at READ COMMITTED with explicit `SELECT … FOR UPDATE`. READ COMMITTED is sufficient because every decision re-reads its rows under a lock and the guarded `UPDATE` re-evaluates its `WHERE` after waiting.

## Seed data
`prisma/seed.ts` (idempotent) creates 6 synthetic users, 8 properties in 7 Indian cities, 12 room types, 36 rate plans, 180 nights of inventory each, and two seasonal periods (festive peak ×1.35, monsoon value ×0.85).
