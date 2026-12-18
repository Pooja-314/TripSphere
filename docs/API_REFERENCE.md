# API Reference

Generated from [`apps/api/openapi.yaml`](../apps/api/openapi.yaml) (OpenAPI 3.1), which `tests/openapi.test.ts` checks against the live Express router on every test run: an undocumented route or a documented-but-missing route fails the build. Interactive docs: `http://localhost:4000/docs` (Express) and `http://localhost:8000/docs` (FastAPI).

## Conventions

- Auth: `Authorization: Bearer <access JWT>` (15 min). Refresh via the `ts_refresh` httpOnly cookie on `POST /api/auth/refresh`.
- Idempotency: `Idempotency-Key` (8–100 chars) is **required** on `POST /api/holds`, `POST /api/bookings`, `POST /api/bookings/{id}/pay`. Replays return the stored response with `Idempotent-Replayed: true`; same key + different body → 422; concurrent duplicate → 409.
- Errors: `{"error":{"code","message","details","requestId"}}`. Every response carries `x-request-id`.
- Money: strings with 2 decimals (INR), e.g. `"21792.24"`. Dates: `YYYY-MM-DD`.
- Rate limits: 300 req/min per client on `/api`; 20 **failed** auth attempts per 15 min.

## System

| Method | Path | Summary | Auth / roles | Responses |
|---|---|---|---|---|
| GET | `/health` | Liveness | Public | 200 |
| GET | `/ready` | Readiness (database, redis, pricing service) | Public | 200, 503 |

## Auth

| Method | Path | Summary | Auth / roles | Responses |
|---|---|---|---|---|
| POST | `/api/auth/register` | Register a traveler account | Public | 201, 400, 409, 429 |
| POST | `/api/auth/login` | Log in | Public | 200, 400, 401, 429 |
| POST | `/api/auth/refresh` | Rotate refresh token (cookie ts_refresh) and get a new access token | Public | 200, 401 |
| POST | `/api/auth/logout` | Revoke the current refresh token | Public | 204 |
| GET | `/api/auth/me` | Current user | Bearer | 200, 401 |
| PATCH | `/api/auth/me` | Update profile | Bearer | 200, 400, 401 |
| POST | `/api/auth/change-password` | Change password (revokes all sessions) | Bearer | 200, 400, 401 |

## Payments

| Method | Path | Summary | Auth / roles | Responses |
|---|---|---|---|---|
| POST | `/api/webhooks/payments` | Sandbox payment provider webhook | Public | 200, 400, 401 |
| POST | `/api/bookings/{id}/pay` | Pay with a sandbox test token | Bearer · Idempotency-Key | 200, 202, 400, 401, 409 |

## Catalogue

| Method | Path | Summary | Auth / roles | Responses |
|---|---|---|---|---|
| GET | `/api/properties/{idOrSlug}` | Property detail with room types and rate plans | Public | 200, 404 |
| GET | `/api/room-types/{id}/calendar` | Availability calendar for a room type | Public | 200, 400 |
| GET | `/api/me/recommendations` | Personalised recommendations (from FastAPI) | Bearer | 200, 401 |

## Reservations

| Method | Path | Summary | Auth / roles | Responses |
|---|---|---|---|---|
| POST | `/api/holds` | Create an expiring inventory hold | any authenticated · Idempotency-Key | 201, 400, 401, 409, 422, 429, 503 |
| GET | `/api/holds/{id}` | Get own hold | Bearer | 200, 401, 403, 404 |
| DELETE | `/api/holds/{id}` | Release own hold | Bearer | 200, 401, 409 |
| POST | `/api/bookings` | Create a reservation from an active hold | Bearer · Idempotency-Key | 201, 400, 401, 409 |
| GET | `/api/bookings` | List own reservations | Bearer | 200, 400, 401 |
| GET | `/api/bookings/{id}` | Reservation detail | owner, own property manager, support, admin | 200, 401, 404 |
| POST | `/api/bookings/{id}/cancellation-quote` | Preview cancellation fee and refund | Bearer | 200, 401 |
| POST | `/api/bookings/{id}/cancel` | Cancel a reservation | owner, own property manager (full refund), support, admin | 200, 400, 401, 403, 409 |
| GET | `/api/bookings/{id}/itinerary.ics` | Download itinerary (iCalendar) | Bearer | 200, 401, 409 |

## Notifications

| Method | Path | Summary | Auth / roles | Responses |
|---|---|---|---|---|
| GET | `/api/notifications` | List notifications | Bearer | 200, 401 |
| POST | `/api/notifications/read-all` | Mark all read | Bearer | 200, 401 |
| POST | `/api/notifications/{id}/read` | Mark one read | Bearer | 200, 401 |

## Manager

| Method | Path | Summary | Auth / roles | Responses |
|---|---|---|---|---|
| GET | `/api/manager/properties` | List managed properties (admin: all) | PROPERTY_MANAGER, ADMIN | 200, 401 |
| POST | `/api/manager/properties` | Create property (geocoded) | PROPERTY_MANAGER, ADMIN | 201, 400, 401 |
| PATCH | `/api/manager/properties/{id}` | Update own property | owner manager, ADMIN | 200, 400, 401, 403 |
| POST | `/api/manager/properties/{id}/room-types` | Add room type and generate inventory | Bearer | 201, 400, 401 |
| PATCH | `/api/manager/room-types/{id}` | Update room type | Bearer | 200, 400, 401 |
| GET | `/api/manager/room-types/{id}/inventory` | Inventory for a date range | Bearer | 200, 400, 401 |
| PUT | `/api/manager/room-types/{id}/inventory` | Set sellable units for a date range | Bearer | 200, 400, 401, 409 |
| POST | `/api/manager/room-types/{id}/rate-plans` | Create rate plan | Bearer | 201, 400, 401 |
| PATCH | `/api/manager/rate-plans/{id}` | Update rate plan | Bearer | 200, 400, 401 |
| POST | `/api/manager/properties/{id}/seasonal-rates` | Add seasonal multiplier | Bearer | 201, 400, 401 |
| DELETE | `/api/manager/seasonal-rates/{id}` | Delete seasonal rate | Bearer | 204, 401 |
| GET | `/api/manager/properties/{id}/reservations` | Reservations at own property | Bearer | 200, 400, 401 |
| GET | `/api/manager/properties/{id}/analytics` | Occupancy, ADR, RevPAR (FastAPI) | Bearer | 200, 400, 401 |

## Support

| Method | Path | Summary | Auth / roles | Responses |
|---|---|---|---|---|
| GET | `/api/support/bookings` | Look up bookings by reference or guest email | SUPPORT_AGENT, ADMIN | 200, 400, 401 |
| GET | `/api/support/bookings/{id}` | Booking with payments, refunds and audit trail | Bearer | 200, 401 |
| POST | `/api/support/bookings/{id}/verify` | Verify caller identity against booking | Bearer | 200, 400, 401 |
| POST | `/api/support/bookings/{id}/cancel` | Assisted cancellation (optional fee waiver) | Bearer | 200, 400, 401 |
| GET | `/api/support/refunds` | Refund tracking | Bearer | 200, 400, 401 |
| POST | `/api/support/refunds/{id}/retry` | Retry a dead-lettered refund | Bearer | 200, 401, 409 |

## Admin

| Method | Path | Summary | Auth / roles | Responses |
|---|---|---|---|---|
| GET | `/api/admin/users` | Users | ADMIN | 200, 400, 401 |
| PATCH | `/api/admin/users/{id}` | Change role / activate / deactivate (revokes sessions) | Bearer | 200, 400, 401 |
| GET | `/api/admin/properties` | All properties | Bearer | 200, 401 |
| PATCH | `/api/admin/properties/{id}` | Activate / deactivate property | Bearer | 200, 400, 401 |
| GET | `/api/admin/reservations` | All reservations | Bearer | 200, 400, 401 |
| GET | `/api/admin/payments` | Payment monitoring | Bearer | 200, 400, 401 |
| GET | `/api/admin/refunds` | Refund monitoring | Bearer | 200, 400, 401 |
| GET | `/api/admin/analytics` | Platform analytics | Bearer | 200, 401 |
| GET | `/api/admin/audit-logs` | Audit logs | Bearer | 200, 400, 401 |
| GET | `/api/admin/failed-jobs` | Unresolved dead-letter jobs | Bearer | 200, 401 |
| POST | `/api/admin/integrations/supplier/sync` | Sync properties from the simulated MockBeds supplier | Bearer | 200, 400, 401, 502 |

## FastAPI (search & pricing)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/search` | Public | destination, dates, guests, rooms, price, stars, amenities, sort, paging; returns ranked results with `score_breakdown` |
| GET | `/properties/{id}/availability` | Public | per-room availability and priced rate plans |
| GET | `/recommendations?property_id=` | Public | similar properties |
| GET | `/analytics/destinations` | Public | destination analytics |
| POST | `/pricing/quote` | X-Internal-Key | authoritative quote |
| POST | `/pricing/cancellation-fee` | X-Internal-Key | timezone-aware cancellation fee |
| GET | `/internal/recommendations/users/{id}` | X-Internal-Key | personalised recommendations |
| GET | `/internal/analytics/properties/{id}` | X-Internal-Key | occupancy, ADR, RevPAR |
| GET | `/health`, `/ready` | Public | liveness / readiness |

The browser reaches the public FastAPI routes only through the web app's `/search-api/*` proxy, which forwards `GET` on public prefixes only.

## Example: hold → book → pay

```bash
TOKEN=$(curl -s localhost:4000/api/auth/login -H "content-type: application/json" \
  -d "{\"email\":\"traveler@tripsphere.test\",\"password\":\"TripSphere#2026\"}" | jq -r .accessToken)
curl -s localhost:4000/api/holds -H "authorization: Bearer $TOKEN" -H "Idempotency-Key: $(uuidgen)" \
  -H "content-type: application/json" -d "{\"ratePlanId\":\"<id>\",\"checkIn\":\"2027-01-10\",\"checkOut\":\"2027-01-12\",\"adults\":2}"
curl -s localhost:4000/api/bookings -H "authorization: Bearer $TOKEN" -H "Idempotency-Key: $(uuidgen)" \
  -H "content-type: application/json" -d "{\"holdId\":\"<hold>\",\"guestName\":\"Tara Traveler\",\"guestEmail\":\"traveler@tripsphere.test\"}"
curl -s localhost:4000/api/bookings/<id>/pay -H "authorization: Bearer $TOKEN" -H "Idempotency-Key: $(uuidgen)" \
  -H "content-type: application/json" -d "{\"paymentToken\":\"tok_success\"}"
```
