# TripSphere — Travel Search, Hotel Inventory & Reservation Platform

TripSphere is one integrated travel platform for four roles — **Traveler, Property Manager, Booking Support Agent and Platform Administrator**. Its core guarantee is that **room inventory can never be oversold**: not under concurrent checkouts, payment failures, duplicate webhooks or expired holds.

| Layer | Technology |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, TanStack Query 5, Zod |
| Booking API | Node.js 22, Express 5, modular REST, Prisma 6 (Rust-free client + `@prisma/adapter-pg`) |
| Search & pricing | Python 3.13, FastAPI, Pydantic 2, psycopg 3 (read-only) |
| Data | PostgreSQL 16 (transactions, row locks, CHECK constraints, partial unique indexes) |
| Jobs | Redis 7 + BullMQ (emails, refunds, webhook delivery, hold-expiry sweeps) |
| Testing | Vitest, Supertest, React Testing Library, Pytest + HTTPX, Playwright |
| Delivery | Docker, Docker Compose, GitHub Actions (CI, CodeQL, approval-gated release) |

```mermaid
flowchart LR
  B[Browser] -->|same-origin /api, /search-api| W[Next.js web :3000]
  W -->|REST + JWT| A[Express API :4000]
  W -->|GET search/availability| S[FastAPI search & pricing :8000]
  A -->|quotes, cancellation fees<br/>X-Internal-Key| S
  A -->|transactions + row locks| P[(PostgreSQL)]
  S -->|read-only| P
  A -->|enqueue| R[(Redis / BullMQ)]
  K[Worker] --> R
  K --> P
  K -->|signed webhooks| A
  K -->|SMTP| M[Mailpit / SMTP]
```

## Quick start (Docker, zero cost, fully local)

```bash
cp .env.example .env              # placeholders work locally; replace for anything public
docker compose up --build
```

| URL | What |
|---|---|
| http://localhost:3000 | Web app |
| http://localhost:4000/docs | Swagger UI (Express API, OpenAPI 3.1) |
| http://localhost:8000/docs | FastAPI search & pricing docs |
| http://localhost:8025 | Mailpit (every email the platform sends) |

Synthetic demo accounts (password `TripSphere#2026`): `traveler@`, `traveler2@`, `manager@`, `manager2@`, `support@`, `admin@` — all `@tripsphere.test`.

Sandbox payment tokens: `tok_success`, `tok_declined`, `tok_insufficient_funds`, `tok_timeout` (charge succeeds, response is "lost"; the signed webhook confirms the booking later). No card data is ever collected.

## Local development without Docker

```bash
npm ci
python3 -m venv services/search/.venv && services/search/.venv/bin/pip install -r services/search/requirements-dev.txt
# PostgreSQL 16 + Redis 7 running locally; create apps/api/.env and services/search/.env from .env.example
cd apps/api && npx prisma generate && npx prisma migrate deploy && npm run db:seed
npm run dev                                   # API :4000   (apps/api)
npm run dev:worker                            # worker      (apps/api)
services/search/.venv/bin/uvicorn app.main:app --port 8000 --app-dir services/search
npm run dev -w apps/web                       # web :3000
```

Networks that block `binaries.prisma.sh` can use `npm run db:migrate:offline` (applies the same migration SQL with psql and records it in `_prisma_migrations`).

## Tests

```bash
npm test -w apps/api           # 55 tests: concurrency, incidents, auth/RBAC, bookings, roles, API contract (real PostgreSQL + real FastAPI)
npm test -w apps/web           # 8 component/client tests (React Testing Library)
cd services/search && pytest   # 31 tests: Decimal pricing, timezone boundaries, search/ranking via HTTPX
cd apps/web && npx playwright test   # 7 end-to-end journeys against the running stack (desktop + mobile)
```

Results of the last local run are recorded in [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md).

## Repository layout

```
apps/api            Express API, Prisma schema & migrations, BullMQ worker, tests, openapi.yaml
apps/web            Next.js frontend, RTL tests, Playwright e2e
services/search     FastAPI search, availability, ranking, recommendations, analytics, pricing engine
.github/workflows   ci.yml, codeql.yml, release.yml
docs/               Architecture, design, security, testing, deployment, incident and evidence docs
submission/         The two submission PDFs
```

## Documentation

[Project overview](docs/PROJECT_OVERVIEW.md) · [Architecture](docs/ARCHITECTURE.md) · [High-level design](docs/HIGH_LEVEL_DESIGN.md) · [Low-level design](docs/LOW_LEVEL_DESIGN.md) · [Database design](docs/DATABASE_DESIGN.md) · [ER diagram](docs/ER_DIAGRAM.md) · [API reference](docs/API_REFERENCE.md) · [Security](docs/SECURITY.md) · [Testing strategy](docs/TESTING_STRATEGY.md) · [CI/CD](docs/CI_CD.md) · [Deployment](docs/DEPLOYMENT.md) · [Backup & restore](docs/BACKUP_RESTORE.md) · [Integrations](docs/INTEGRATIONS.md) · [Incident runbook](docs/INCIDENT_RUNBOOK.md) · [Incident postmortems](docs/INCIDENT_POSTMORTEMS.md) · [Assessment evidence matrix](docs/ASSESSMENT_EVIDENCE_MATRIX.md) · [Technical decisions](docs/TECHNICAL_DECISIONS.md) · [Limitations](docs/LIMITATIONS.md)

## Data and safety notes

All data is synthetic. Payments, the hotel-supplier feed and (by default) geocoding are **simulated** adapters; email is real SMTP into a local Mailpit catcher. See [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).
