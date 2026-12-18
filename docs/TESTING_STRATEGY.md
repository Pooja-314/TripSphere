# Testing Strategy

Principle: **anything that verifies database behaviour runs against a real PostgreSQL**, and API tests talk to the **real FastAPI pricing service** (started by `tests/global-setup.ts`). Nothing in the booking path is mocked. Concurrency is tested with genuinely parallel HTTP requests and parallel engine calls.

## Pyramid

| Layer | Tool | Location | Count |
|---|---|---|---|
| Pricing unit tests (Decimal, rounding, slabs, seasons, occupancy, discounts, capacity, cancellation fees, timezone boundaries) | Pytest | `services/search/tests/test_pricing.py` | 19 (incl. parametrised) |
| FastAPI integration (search, filters, sorting, ranking, availability, internal auth, validation, analytics) | Pytest + HTTPX `TestClient` | `services/search/tests/test_api.py` | 12 |
| Concurrency & consistency | Vitest + Supertest + Prisma | `apps/api/tests/consistency.test.ts` | 17 |
| Incident simulations | Vitest | `apps/api/tests/incidents.test.ts` | 8 |
| Auth, tokens, RBAC, resource authorization | Vitest + Supertest | `apps/api/tests/auth.test.ts` | 11 |
| Booking lifecycle, validation, ownership, cancellations/refunds | Vitest + Supertest | `apps/api/tests/bookings.test.ts` | 10 |
| Manager / support / admin / supplier integration | Vitest + Supertest | `apps/api/tests/roles.test.ts` | 8 |
| API contract (router ⇔ OpenAPI) | Vitest | `apps/api/tests/openapi.test.ts` | 1 |
| Components and client | Vitest + React Testing Library | `apps/web/tests/components.test.tsx` | 8 |
| End-to-end journeys | Playwright (desktop + Pixel 7) | `apps/web/e2e/journeys.spec.ts` | 7 |

## Coverage of required scenarios

| Scenario | Test(s) |
|---|---|
| Concurrent reservations | 25 parallel holds on 3 rooms → exactly 3 × 201, 22 × 409; multi-unit all-or-nothing |
| Overlapping dates | overlapping vs adjacent stays on a 1-room type |
| Database constraints | raw SQL oversell / negative units rejected by CHECK constraints |
| Timezone boundaries | same UTC instant → fee in `Asia/Kolkata`, free in `America/New_York`; exact 24 h boundary; `Pacific/Kiritimati` API test |
| Expired holds | expiry releases inventory and expires reservation; 3 concurrent sweepers expire each hold once; pay-after-expiry 409 |
| Payment failures | 3 declines → `PAYMENT_FAILED` + inventory released; never confirmed |
| Duplicate callbacks | 5 concurrent identical webhooks → applied once; event row unique |
| Payment vs expiry race | 5 iterations of settle ‖ sweep: booked XOR released, invariant holds |
| Late payments | rooms free → confirmed; rooms resold → full automatic refund |
| Duplicate charges / amount mismatch | refunded, never kept |
| Cancellation and refunds | FLEXIBLE free, FLEXIBLE < 24 h first-night fee, NON_REFUNDABLE no refund, staff waiver, unpaid cancel releases hold, concurrent cancels restore once |
| Idempotency | concurrent same-key requests execute once; replay header; key reuse 422 |
| Invalid inputs | same-day stay, past dates, > 30 nights, bad UUID/date, over-capacity 422, missing key, malformed JSON, bad email, raw card number |
| AuthN/AuthZ | see SECURITY.md evidence column |
| Integrations | supplier sync idempotent + bad credentials 502; geocoder; pricing outage 503; provider timeout; refund outage |
| End-to-end | register (client validation) → search → property → reserve → declined → paid → .ics download → cancel → refund → notification; role consoles; auth redirect |

## Last local run (this environment, 18 Dec 2026)

| Suite | Command | Result |
|---|---|---|
| API (Vitest) | `npm test -w apps/api` | **55 passed / 55** (6 files, ≈14 s) |
| Web (Vitest + RTL) | `npm test -w apps/web` | **8 passed / 8** |
| FastAPI (Pytest) | `pytest` | **31 passed / 31** |
| E2E (Playwright, system Chrome) | `npx playwright test` | **7 passed / 7** (6 desktop + 1 mobile) |
| Type-check & format | `npm run lint`, `npm run format:check`, `ruff check` | clean |
| Frontend production build | `next build` | success (16 routes) |

Environment notes: Playwright ran with system Chrome (`CHROME_PATH`) because the sandbox blocks Playwright's browser CDN; CI installs Playwright Chromium. GitHub Actions results are **not** included here because the push to GitHub was blocked (see LIMITATIONS.md).

## Running
```bash
npm test -w apps/api                                  # needs PostgreSQL; starts FastAPI itself
npx vitest run tests/consistency.test.ts tests/incidents.test.ts   # concurrency only (apps/api)
cd services/search && pytest
cd apps/web && npm test && npx playwright test        # e2e needs the stack running
```
