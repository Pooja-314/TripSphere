# Project Overview

## Problem
Hotel booking systems fail in expensive, visible ways: two guests are sold the last room, a declined card still produces a "confirmed" email, a refund is paid twice after a webhook retry, or a cart hold never releases inventory. Most demo projects ignore these failure modes. TripSphere treats them as the primary requirement.

## Objectives
1. Let travelers discover destinations, search with live availability, compare transparently priced rate plans, hold a room, pay, cancel and get refunds.
2. Give property managers real control over properties, room types, nightly inventory, rate plans and seasonal pricing, with occupancy/ADR/RevPAR analytics.
3. Give support agents safe tools: booking lookup, caller verification, assisted cancellation with fee waiver, refund tracking and a full audit trail.
4. Give administrators oversight: users and roles, properties, reservations, payments, refunds, platform analytics, audit logs, dead-letter jobs and supplier sync.
5. **Prove** — with concurrent tests on a real database — that inventory never goes negative or oversells.

## User roles

| Role | Can do | Enforced by |
|---|---|---|
| Traveler | Register, search, hold, book, pay, cancel own bookings, itinerary (.ics), notifications, recommendations | JWT + ownership checks (others' bookings return 404) |
| Property Manager | CRUD own properties, room types, inventory, rate plans, seasons; view own reservations & analytics; cancel (full refund) | `requireRole` + per-property ownership |
| Support Agent | Lookup/verify bookings, assisted cancellation (optional fee waiver), refund tracking and retry, audit history | `requireRole('SUPPORT_AGENT','ADMIN')` |
| Administrator | Everything above plus users/roles, property status, platform monitoring, audit logs, failed jobs, supplier sync | `requireRole('ADMIN')` |

## Functional requirements (implemented)
- Search by destination, dates, guests and rooms; filters (price, stars, amenities); sorting (relevance, price, rating, stars); ranking breakdown returned per result.
- Property detail with per-room availability calendar and live rate-plan quotes.
- 10-minute inventory holds with countdown; automatic expiry releases inventory.
- Reservation from hold, sandbox payment with success/decline/insufficient-funds/timeout outcomes, retry while the hold is active, max 3 failed attempts.
- Cancellation with policy-driven fees (FLEXIBLE / MODERATE / NON_REFUNDABLE), timezone-aware deadlines, automatic refunds with retry and dead-lettering.
- In-app notifications and transactional emails for every booking state change.
- Manager inventory calendar, bulk unit changes (cannot go below committed units), rate plans, seasonal multipliers, analytics.
- Support and admin consoles as described above.

## Non-functional requirements

| Requirement | How it is met |
|---|---|
| Consistency | Row-locked transactions, CHECK constraints, idempotency keys, partial unique indexes |
| Money accuracy | `Decimal` in Python, `NUMERIC(12,2)` in PostgreSQL, money serialised as 2-dp strings |
| Security | bcrypt, short-lived JWT + rotating refresh tokens with reuse detection, RBAC, Helmet, CORS allow-list, rate limits, audit log, log redaction |
| Reliability | Timeouts + bounded retries on every outbound call, fail-closed pricing, webhook + reconciler for lost responses, DB-backed sweepers |
| Operability | `/health`, `/ready`, Prometheus `/metrics`, request IDs end to end, structured JSON logs |
| Portability | Everything runs locally in Docker Compose at zero cost; degraded mode runs without Redis |
| Accessibility | Labelled controls, `role=alert/status/timer`, keyboard-focus styles, semantic tables |
