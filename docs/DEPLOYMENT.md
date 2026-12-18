# Deployment Readiness (₹0, no card, no billing account)

**Nothing was deployed and no external account was created.** This document prepares the deployment you will perform. Free-tier facts below were checked on 18 Dec 2026 against provider pages; re-check before you rely on them.

## Constraints applied
₹0 cost · no credit/debit card · no billing account · no automatic paid upgrades · no assumption that previously used Render/Upstash quotas are available.

## Provider research

| Provider | Free offer (as published) | Card / billing? | Fit for TripSphere |
|---|---|---|---|
| **Own machine + Docker Compose** | everything in this repo | none | ✅ Full stack, all features (recommended baseline) |
| **Cloudflare Quick Tunnel** (`cloudflared tunnel --url`) | temporary `trycloudflare.com` HTTPS URL, no account, no DNS; 200 in-flight requests, no SLA, for testing | none | ✅ Public demo URL for the locally running stack |
| **Neon** Free | 1 GB storage/project, 100 CU-hours/project/month, scale-to-zero after 5 min | no card | ✅ PostgreSQL if you need a hosted DB |
| **Vercel** Hobby | free, personal/non-commercial use, paused when limits exceeded (no overage billing) | no card | ✅ Next.js web (set `API_INTERNAL_URL`/`SEARCH_INTERNAL_URL`) |
| **Render** Free | web services: 750 instance-hours per workspace/month, spin down after 15 min idle (~1 min wake), ephemeral disk, SMTP ports blocked; free Postgres expires after 30 days | no card stated, but reports of card checks in some regions | ⚠ API + FastAPI possible only if your workspace still has hours; two always-on services exceed 750 h |
| **Koyeb** | one free instance | card required (verification hold) | ❌ excluded |
| **Fly.io** | trial only for new users | card after trial | ❌ excluded |
| **Railway** | one-time trial credit | — | ❌ not sustainable at ₹0 |
| **Oracle Cloud Always Free** | 4 Arm OCPU / 24 GB VM | card required for identity verification | ❌ excluded |

Sources: render.com/docs/free, neon.com/pricing and Neon free-plan FAQ, vercel.com/docs/plans/hobby, koyeb.com/docs/faq/pricing, developers.cloudflare.com (Quick Tunnels), oracle.com/cloud/free/faq.

## What can and cannot be hosted under the restrictions

| Component | Hostable at ₹0 without a card? | Option |
|---|---|---|
| Web (Next.js) | Yes | Local compose, or Vercel Hobby |
| PostgreSQL | Yes | Local compose, or Neon Free |
| Express API | Local yes; hosted only conditionally | Local compose; Render free if hours remain |
| FastAPI | Local yes; hosted only conditionally | Local compose; Render free if hours remain |
| Worker (long-running) | Local only | Free PaaS tiers sleep or don't offer background workers. Without it, set `REDIS_URL=` and the API runs the sweepers in-process (degraded mode, verified) |
| Redis | Local only (by policy) | Compose `redis`; or omit (degraded mode) |
| Email | Local Mailpit | Real outbound SMTP would need a provider account; Render free blocks SMTP ports anyway |

## Option A — recommended: local stack + temporary public URL

```mermaid
flowchart LR
  V[Visitor] -->|https://random.trycloudflare.com| CF[Cloudflare edge]
  CF -->|outbound-only tunnel| CL[cloudflared on your PC]
  CL --> W[web :3000]
  subgraph "Your PC — docker compose"
    W --> A[api] --> P[(postgres)]
    W --> S[search] --> P
    A --> R[(redis)] --> K[worker]
  end
```

```bash
cp .env.example .env
# set strong values: openssl rand -hex 32 for JWT_ACCESS_SECRET, INTERNAL_API_KEY, PAYMENT_WEBHOOK_SECRET, POSTGRES_PASSWORD
docker compose up -d --build
scripts/share-demo.sh          # prints the https URL; only port 3000 is exposed
```
HTTPS is terminated by Cloudflare; DB, Redis, API and search remain bound to `127.0.0.1`.

## Option B — split free hosting (only if quotas are available)

```mermaid
flowchart LR
  U[Browser] --> V[Vercel Hobby: apps/web]
  V -->|API_INTERNAL_URL| RA[Render free: api]
  V -->|SEARCH_INTERNAL_URL| RS[Render free: search]
  RA --> N[(Neon Free Postgres)]
  RS --> N
  RA -.REDIS_URL empty → in-process sweepers.- RA
```

1. **Neon**: create a project; copy the pooled connection string (`?sslmode=require`). Run migrations from your PC: `cd apps/api && DATABASE_URL=… npx prisma migrate deploy && DATABASE_URL=… SEED_PASSWORD=<new> npm run db:seed`.
2. **Render (api)**: Docker web service, Dockerfile `apps/api/Dockerfile`, context repo root. Env: `DATABASE_URL`, `JWT_ACCESS_SECRET`, `INTERNAL_API_KEY`, `PAYMENT_WEBHOOK_SECRET`, `PRICING_URL=https://<search>.onrender.com`, `PUBLIC_API_URL=https://<api>.onrender.com`, `CORS_ORIGINS=https://<web>.vercel.app`, `REDIS_URL=` (empty), `TRUST_PROXY=1`. Health check path `/health`.
3. **Render (search)**: Docker web service, `services/search/Dockerfile`. Env: `DATABASE_URL`, `INTERNAL_API_KEY`, `CORS_ORIGINS`.
4. **Vercel (web)**: root directory `apps/web`. Env: `API_INTERNAL_URL=https://<api>.onrender.com`, `SEARCH_INTERNAL_URL=https://<search>.onrender.com`.
5. Expect ~1-minute cold starts after 15 idle minutes; pre-warm before a demo.

## Option C — any machine you control (VM, lab server)

```bash
git clone … && cd TripSphere && cp .env.example .env   # real secrets
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
DOMAIN=your.domain docker run -d --name caddy --network tripsphere_default -p 80:80 -p 443:443 \
  -e DOMAIN -v $PWD/deploy/Caddyfile:/etc/caddy/Caddyfile -v caddy_data:/data caddy:2
```
The prod overlay closes DB/Redis/search ports, disables seeding and Mailpit, enables `restart: always` and memory limits, and keeps refresh cookies `Secure`.

## Production checklist
- [ ] New random secrets (≥ 32 bytes) — never reuse `.env.example` values; set `SEED=false` or a new `SEED_PASSWORD`.
- [ ] HTTPS everywhere (Cloudflare tunnel, Caddy, or platform TLS); `NODE_ENV=production`, `COOKIE_INSECURE=false`.
- [ ] `CORS_ORIGINS` = exact web origin; `TRUST_PROXY` = number of proxies in front of the API.
- [ ] Database private: no public port (compose prod overlay) or provider IP allow-list + `sslmode=require`.
- [ ] `GET /ready` returns 200; Swagger reachable; `/metrics` returns 404 without the internal key.
- [ ] Nightly `scripts/backup.sh` + monthly restore drill ([BACKUP_RESTORE.md](BACKUP_RESTORE.md)).
- [ ] Uptime check on `/health` (e.g. a free uptime monitor or a cron `curl` on your PC).

## Monitoring
- Liveness `/health` on api, search, web; readiness `/ready` (DB, Redis, pricing, email mode).
- Prometheus metrics at `/metrics` (default process metrics + `http_request_duration_seconds` by route/status).
- Structured JSON logs (pino) with `requestId`; secrets redacted. `docker compose logs -f api worker`.
- Business signals to watch: `failed_jobs` unresolved count and `activeHolds` (admin analytics), payments stuck `PENDING`, refunds `FAILED`.
