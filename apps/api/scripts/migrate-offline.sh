#!/usr/bin/env bash
# Applies prisma/migrations/*/migration.sql with psql and records them in _prisma_migrations
# exactly like `prisma migrate deploy` does. Use only where Prisma's native engine cannot be
# downloaded; CI and Docker run the real `prisma migrate deploy`.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DATABASE_URL:?DATABASE_URL required}"
URL="${DATABASE_URL%%\?*}"
psql "$URL" -q -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
  "id" VARCHAR(36) PRIMARY KEY, "checksum" VARCHAR(64) NOT NULL, "finished_at" TIMESTAMPTZ,
  "migration_name" VARCHAR(255) NOT NULL, "logs" TEXT, "rolled_back_at" TIMESTAMPTZ,
  "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "applied_steps_count" INTEGER NOT NULL DEFAULT 0);
SQL
for dir in prisma/migrations/*/; do
  name=$(basename "$dir")
  done_already=$(psql "$URL" -tAc "SELECT 1 FROM _prisma_migrations WHERE migration_name='$name' AND finished_at IS NOT NULL")
  [ -n "$done_already" ] && continue
  sum=$(sha256sum "$dir/migration.sql" | cut -d' ' -f1)
  psql "$URL" -q -v ON_ERROR_STOP=1 --single-transaction -f "$dir/migration.sql" \
    -c "INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count) VALUES (gen_random_uuid()::text, '$sum', now(), '$name', 1)"
  echo "applied $name"
done
