# Incident Runbook

Severity: **SEV1** money or inventory wrong / site down · **SEV2** a core flow degraded · **SEV3** minor.

## First five minutes
1. `curl -s localhost:4000/ready | jq` → which dependency is down (database, redis, pricing, email mode).
2. `docker compose ps` and `docker compose logs --since 10m api worker search | grep -E '"level":(40|50)'`.
3. Grab a `requestId` from the user's error message and `grep` it across logs and `audit_logs.request_id`.
4. Check the invariants (must always be 0):
```sql
SELECT count(*) FROM room_inventory WHERE held_units + booked_units > total_units;           -- oversell
SELECT count(*) FROM reservations r WHERE status='CONFIRMED' AND NOT EXISTS
  (SELECT 1 FROM payments p WHERE p.reservation_id=r.id AND p.status IN ('SUCCEEDED','REFUNDED','PARTIALLY_REFUNDED'));
SELECT count(*) FROM payments WHERE status='PENDING' AND created_at < now() - interval '10 minutes';
SELECT count(*) FROM refunds WHERE status='FAILED';
SELECT count(*) FROM failed_jobs WHERE resolved_at IS NULL;
```

## Playbooks

| Symptom | Likely cause | Action |
|---|---|---|
| Holds fail with 503 `UPSTREAM_UNAVAILABLE`, `/ready` pricing down | FastAPI down or DB pool exhausted | `docker compose restart search`; check `search` logs; no cleanup needed — nothing was allocated (fail closed) |
| Payments stuck `PENDING` | provider response lost and webhook not delivered (worker down) | ensure `worker` is running; reconciler settles payments > 2 min old every 30 s; manual: `node -e "import('./dist/src/services/reservations.js').then(m=>m.reconcilePendingPayments(0)).then(()=>process.exit())"` in the api container |
| Refunds `FAILED` / failed_jobs growing | provider outage exhausted 5 attempts | once provider is healthy: Support console → Refund tracking → Retry (or `POST /api/support/refunds/:id/retry`); idempotent, cannot double-refund |
| Rooms appear sold out but no bookings | abandoned holds not expiring (worker/Redis down) | check worker; sweeper also runs in-process when `REDIS_URL` is empty; manual: same command with `m.expireHolds()` |
| Spike of 409 `SOLD_OUT` | genuine demand or a hoarding client | check `inventory_holds` per user (cap is 5 active); rate-limit logs |
| Spike of 401 `REFRESH_TOKEN_REUSED` | token theft or a buggy client replaying refresh | inspect `audit_logs action='auth.refresh_reuse_detected'`; families are already revoked; consider rotating `JWT_ACCESS_SECRET` (forces all re-login) |
| Webhooks 401 `BAD_SIGNATURE` | secret mismatch between api and worker, or clock skew > 5 min | compare `PAYMENT_WEBHOOK_SECRET` in both; check host clock (NTP) |
| Redis down | — | bookings continue; emails queue fails over to inline send; restart redis; DB sweepers recover pending work |
| Database down | — | SEV1: everything that writes fails with 500; restore service or fail over; if data loss, follow BACKUP_RESTORE.md |

## Communication
Post status every 30 min for SEV1/2: impact, current hypothesis, next update time. After resolution, write a postmortem using the template in INCIDENT_POSTMORTEMS.md within 48 h.
