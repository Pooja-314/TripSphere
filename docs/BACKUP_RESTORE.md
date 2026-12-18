# Backup & Restore

## What is backed up
PostgreSQL is the only stateful system of record. Redis holds only queued work that the DB sweepers can regenerate (pending refunds, due holds, stuck payments), so it is not part of the recovery point.

## Backup
```bash
# host with pg_dump 16
DATABASE_URL=postgresql://trip:…@localhost:5432/tripsphere scripts/backup.sh backups
# inside docker compose
docker compose exec -T postgres pg_dump -U trip -d tripsphere -Fc > backups/tripsphere-$(date -u +%Y%m%dT%H%M%SZ).dump
```
`scripts/backup.sh` writes a compressed custom-format dump (consistent MVCC snapshot), a `.sha256` checksum, and keeps the newest 14 dumps. Schedule it nightly (cron / Task Scheduler) and copy dumps off the machine (e.g. an external drive or a personal cloud folder you already have).

## Restore
```bash
createdb tripsphere_restore
TARGET_DATABASE_URL=postgresql://trip:…@localhost:5432/tripsphere_restore scripts/restore.sh backups/tripsphere-….dump
```
`restore.sh` verifies the checksum, restores with `--exit-on-error`, then runs invariant checks: migrations applied, **zero oversold nights**, and **zero confirmed reservations without a captured payment**. Point `DATABASE_URL` at the restored DB (or rename databases) and restart `api`, `worker`, `search`.

## Restore drill — executed 18 Dec 2026 (this environment)
```
backup.sh  → /tmp/bk/tripsphere-20261218T082257Z.dump (134 KB) + .sha256
restore.sh → checksum OK
             migrations=1  oversold_nights=0  reservations=6  confirmed_without_capture=0
source:   6 reservations, 10 payments, 59 audit rows, 3 booked room-nights
restored: 6 reservations, 10 payments, 59 audit rows, 3 booked room-nights
```

## Objectives
| Metric | Target (self-hosted) |
|---|---|
| RPO | ≤ 24 h with nightly dumps (tighten with WAL archiving if needed) |
| RTO | ≤ 30 min: create DB, restore, run checks, restart services |

On Neon, point-in-time restore within the free plan's history window is an extra option; logical dumps remain the portable baseline.

## After a restore
1. Holds that were `ACTIVE` at backup time are expired by the first sweep (inventory returns automatically).
2. Payments left `PENDING` are settled by the reconciler from the provider's records.
3. `PENDING` refunds are retried by `retry-refunds`; provider idempotency (refund id) prevents double refunds.
