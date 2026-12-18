# Assessment 14 — Production Deployment Readiness: Verification Evidence

Executed 18 Dec 2026, 17:17–17:19 UTC, against commit `037287e`, using the existing builds and scripts. No code, architecture or dependency changes were made.

**Environment.** The checks ran on the cloud build workspace with the production builds started as native processes: API and worker with `NODE_ENV=production` and `TRUST_PROXY=1`, FastAPI under uvicorn, Next.js with `next start`, plus PostgreSQL 16.15 and Redis 7. Docker was not available. The workspace has no Docker daemon, and the owner's PC workspace could not start because the machine is low on disk space. Container-level checks are therefore marked **Unverified** below. Docker image builds are covered by the GitHub Actions `docker` job.

Raw logs (secrets and tokens redacted):
- [`health-monitoring-verification.log`](health-monitoring-verification.log)
- [`backup-restore-verification.log`](backup-restore-verification.log)

## Results

| # | Requirement | Result | Evidence |
|---|---|---|---|
| 1 | API liveness `/health` | **PASS** | 200 `{"status":"ok"}` (health log §1) |
| 1 | API readiness `/ready` (DB, Redis, pricing) | **PASS** | 200, `database/redis/pricing: ok`, email `simulated` |
| 1 | Search service `/health` and `/ready` | **PASS** | both 200 |
| 1 | Frontend and same-origin proxy | **PASS** | `/` 200; `/api/*` and `/search-api/*` proxied 200; private `/search-api/pricing/*` blocked (404) |
| 1 | Docker service health (`docker compose ps` health status) | **UNVERIFIED** | No Docker daemon available. Healthchecks are defined in all Dockerfiles and the compose file; the images build in CI |
| 2 | `/metrics` | **PASS** | 404 without `X-Internal-Key` in production; 200 with it; `http_request_duration_seconds` histogram plus process metrics present |
| 2 | Authentication and authorization | **PASS** | login 200; `/auth/me` 401 without a token, 200 with one; traveler → admin endpoint 403; wrong password 401 with a generic message |
| 2 | Structured logs | **PASS** | pino JSON lines (`level, time, pid, hostname, req, res, responseTime, msg`); the caller's `x-request-id` is propagated; `authorization` logged as `[REDACTED]`; the raw token is absent from the log file |
| 2 | Admin operational indicators | **PASS** | `/api/admin/analytics`: revenue, active properties, active holds 0, unresolved failed jobs 0, reservation/payment/refund breakdowns; invariant SQL: oversold nights 0, stuck pending payments 0, failed refunds 0 |
| 3 | Fresh backup (`scripts/backup.sh`) | **PASS** | custom-format dump, 141,611 bytes, 115 TOC entries, written to `/tmp/tripsphere-backups` (outside the repo) |
| 3 | SHA-256 verification | **PASS** | `sha256sum -c` → OK (`d6ab1c5e…83ec`); a deliberately tampered copy → FAILED |
| 4 | Restore drill into a separate temporary DB (`scripts/restore.sh`) | **PASS** | new DB `tripsphere_restore_drill_20261218171841`; checksum OK; `pg_restore --exit-on-error` clean; migrations=1, oversold=0, confirmed-without-capture=0; all 12 row counts and sums match the live DB; CHECK constraints and partial unique indexes present; an oversell attempt on the restored DB is rejected by `inv_no_oversell` |
| 4 | Live database untouched | **PASS** | live counts identical before and after; only `pg_dump` touched the live DB; the temporary DB was not dropped |
| 5 | HTTPS / TLS termination | **PARTIAL** | Verified: the production API sends `Strict-Transport-Security: max-age=31536000; includeSubDomains`, refresh cookies are `Secure`, and CSP and nosniff headers are present. **Unverified:** no TLS endpoint was run (Caddy via `deploy/Caddyfile` and a Cloudflare tunnel need Docker or `cloudflared` plus a domain or public network) |
| 5 | Secure cookies | **PASS** | `ts_refresh`: `HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=604800` |
| 5 | CORS | **PASS** | allowed origin `http://localhost:3000` gets `Access-Control-Allow-Origin`; `https://evil.example` gets none, on simple requests and on preflight |
| 5 | Private DB / Redis networking (compose) | **PASS (static)** | `docker compose config`: dev publishes only to `127.0.0.1`; with the prod overlay, `postgres`, `redis` and `search` publish **no** ports (internal network only). The runtime container network was not exercised |
| 5 | Private networking (running processes) | **PASS with note** | PostgreSQL, Redis, search and web listen on `127.0.0.1` only. The API process listens on `0.0.0.0`, Express's default when no host is set. Under compose, its host port is published on `127.0.0.1` only; on a bare host, keep the API behind a firewall or reverse proxy |
| 5 | Secrets configuration | **PASS** | only `.env.example` is tracked; all real `.env` files are git-ignored; the API refuses to start with a weak `JWT_ACCESS_SECRET`; 0 secret-pattern matches in tracked files; compose requires 5 secrets via `${VAR:?}`; no dumps are tracked |
| 6 | Cloudflare Quick Tunnel | **DOCUMENTED, not executed** | See the limitation below; `cloudflared` was not run (no account or network setup was in scope) |
| — | Final health check | **PASS** | at 17:18:50Z all five endpoints returned 200, and 6 service processes were running |

## Cloudflare Quick Tunnel limitation
`scripts/share-demo.sh` exposes only the web app through a temporary `https://<random>.trycloudflare.com` URL. Public access exists **only while both of these are running**:
1. **the local machine** — powered on, awake, online, with the compose stack up; and
2. **the `cloudflared` process** — closing the terminal, a reboot or a network drop ends the tunnel.

A new run gets a new random URL. Quick Tunnels are meant for testing and come with no uptime guarantee. They suit a live demo, not a permanent deployment. For persistent hosting, follow Options B or C in [DEPLOYMENT.md](../DEPLOYMENT.md).

## Blockers and items not verified
- **Docker runtime**: no daemon here, and the owner's PC workspace needs about 17 GB of free disk space to start. Container health, the compose network and `docker compose up` remain unverified locally. To verify on a machine with Docker, run `docker compose up -d --build`, then `docker compose ps`, which should show api, web and search as `healthy`.
- **Live HTTPS**: not exercised. HSTS and Secure cookies are verified at the application layer only.
- **Quick Tunnel**: not run.

## Hygiene
- The dump and checksum live in `/tmp/tripsphere-backups`, not in the repository.
- Logs mask DB credentials (`trip:***`) and redact tokens, cookies and keys.
- No destructive commands were run: no `DROP`, no `docker rm`, no volume deletion, and nothing was written to the live DB.
- The temporary restore database was left in place. Remove it only once you're satisfied: `DROP DATABASE tripsphere_restore_drill_20261218171841;`
