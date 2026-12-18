# Assessment Evidence Matrix

Status legend: **Verified** = executed and observed in this environment · **Partial** = implemented, some verification still pending · **Pending** = not done. Scores are self-assessed estimates (out of 100 each) based on evidence, not on the presence of documentation; the official handbook rubric was not available to calibrate against.

| # | Assessment | Implementation | Evidence | Status | Est. |
|---|---|---|---|---|---|
| 1 | Travel frontend | `apps/web` — Next.js App Router, TS, Tailwind 4, TanStack Query, Zod; 12 pages for 4 roles, same-origin proxy, live hold countdown, responsive | 8 RTL tests; 7 Playwright journeys (desktop + mobile); screenshots `docs/screenshots/*.png`; production build | Verified | 92 |
| 2 | Booking backend APIs | `apps/api` Express 5 modular REST: 56 documented operations across auth, catalogue, holds, reservations, payments, notifications, manager, support, admin | 55 Vitest/Supertest tests; OpenAPI contract test | Verified | 93 |
| 3 | Reservation database | Prisma schema + migration with CHECK constraints, partial unique indexes, FK, composite indexes; per-night inventory; seed | constraint tests (raw SQL oversell rejected); drift check in CI; backup/restore drill | Verified (migrate via equivalent SQL locally) | 93 |
| 4 | Booking security | bcrypt, JWT + rotating refresh with reuse detection, RBAC, resource auth (404 on foreign bookings), Zod/Pydantic validation, rate limits, Helmet, CORS, audit log, request IDs, redaction, signed webhooks | 11 auth tests + ownership/role tests + INC-4; SECURITY.md evidence column | Verified | 90 |
| 5 | Python pricing engine | `services/search/app/pricing.py`: Decimal-only, seasonal, occupancy bands, rate-plan + long-stay discounts, GST slabs, extra guests, cancellation fees with timezone-aware deadlines | 19 pytest unit tests (rounding, float rejection, slab boundary, 24 h boundary, cross-timezone) | Verified | 92 |
| 6 | FastAPI search/recommendation | search with filters/sort/paging, availability aggregation, explainable ranking, recommendations (property + user), destination & property analytics; read-only DB | 12 pytest + HTTPX integration tests; ranking assumptions in TECHNICAL_DECISIONS.md | Verified | 90 |
| 7 | Reservation consistency engine | `services/reservations.ts`: ordered row locks, guarded atomic updates, expiring holds + sweepers, idempotency keys, payment verification, state machine, cancellation restore, failure recovery, duplicate webhook protection | 17 concurrency tests incl. 25-way race, overlap, sweeper race, payment-vs-expiry race, duplicate webhooks, concurrent cancels | Verified | 96 |
| 8 | Travel integrations | payment sandbox (simulated, signed webhooks), email (real SMTP→Mailpit / simulated), geocoding (mock / real Nominatim), MockBeds supplier (simulated), pricing client; timeouts + bounded retries | supplier sync tests, pricing outage, provider timeout, refund outage; INTEGRATIONS.md marks real vs simulated | Verified (Nominatim live mode not exercised) | 85 |
| 9 | Docker travel stack | 3 multi-stage non-root Dockerfiles (tini, healthchecks), compose with postgres/redis/migrate/search/api/worker/web/mailpit, volumes, health/readiness gating, graceful shutdown, prod overlay | `docker compose config` valid for both files; graceful shutdown in code | **Partial** — images not built here (Docker Hub blocked); CI job will build | 75 |
| 10 | Git collaboration | `main`/`develop`/`feature/*` with `--no-ff` merges, conventional commits, tag `v1.0.0`, CODEOWNERS, PR template, branch-protection recommendations | `git log --graph` in the delivered bundle | **Partial** — push to GitHub blocked (403) | 70 |
| 11 | Travel CI/CD | `ci.yml` (lint, pytest, API incl. concurrency + drift check, web, e2e, security, docker), `codeql.yml`, approval-gated `release.yml` to GHCR, Dependabot | schema-validated with action-validator | **Partial** — workflows have not run on GitHub yet | 72 |
| 12 | Reservation testing | 101 automated tests across 4 frameworks on real PostgreSQL; no mocking of booking logic | TESTING_STRATEGY.md last-run table | Verified | 93 |
| 13 | Travel API documentation | `openapi.yaml` (OpenAPI 3.1) served at `/docs`; FastAPI auto-docs; API_REFERENCE.md generated from the spec; contract test fails on drift | `openapi.test.ts` | Verified | 92 |
| 14 | Production deployment readiness | env-based config validated at boot, prod overlay, Caddy TLS config, share-demo script, provider research with card requirements, health/ready/metrics, backup/restore scripts, degraded mode without Redis | backup/restore drill output; degraded-mode run; DEPLOYMENT.md | Verified (not deployed, by instruction) | 85 |
| 15 | Travel incident simulation | 6 simulated incidents as tests + 2 real postmortems, runbook with SQL invariant checks | `incidents.test.ts`, `consistency.test.ts`; INCIDENT_POSTMORTEMS.md | Verified | 92 |

**Estimated total: ≈ 1,310 / 1,500.** The three Partial items (9, 10, 11) are blocked only by the environment; once the repository is pushed and the first CI run is green, a reasonable estimate rises to ≈ 1,370–1,400.

## Requirement → evidence quick index
- Oversell impossible: `inv_no_oversell` CHECK + `consistency.test.ts › 25 simultaneous holds…`
- Expired holds release inventory: `consistency.test.ts › expired holds release inventory…`
- Payment failure never confirms: `consistency.test.ts › declined payments never confirm…`
- Duplicate webhooks: `consistency.test.ts › duplicate and concurrent webhooks are applied once`
- Decimal money: `test_pricing.py › test_money_rejects_float_and_rounds_half_up`
- Timezone boundaries: `test_pricing.py › test_timezone_boundary_same_utc_instant_different_outcome`; `bookings.test.ts › FLEXIBLE inside 24h…`
- Refresh rotation & revocation: `auth.test.ts › rotates on every refresh…`
- Docs match implementation: `openapi.test.ts`
