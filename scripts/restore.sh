#!/usr/bin/env bash
# Restore a dump into TARGET_DATABASE_URL (must be an empty database), then verify core invariants.
# Usage: TARGET_DATABASE_URL=postgresql://… scripts/restore.sh backups/tripsphere-….dump
set -euo pipefail
: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL required}"
DUMP=${1:?dump file required}
sha256sum -c "$DUMP.sha256"
URL="${TARGET_DATABASE_URL%%\?*}"
pg_restore --dbname "$URL" --no-owner --no-privileges --exit-on-error "$DUMP"
psql "$URL" -v ON_ERROR_STOP=1 -tA <<'SQL'
SELECT 'migrations=' || count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL;
SELECT 'oversold_nights=' || count(*) FROM room_inventory WHERE held_units + booked_units > total_units;
SELECT 'reservations=' || count(*) FROM reservations;
SELECT 'confirmed_without_capture=' || count(*) FROM reservations r
  WHERE r.status = 'CONFIRMED' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.reservation_id = r.id AND p.status IN ('SUCCEEDED','REFUNDED','PARTIALLY_REFUNDED'));
SQL
