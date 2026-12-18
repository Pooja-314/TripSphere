#!/usr/bin/env bash
# Logical backup of the TripSphere database (custom format, compressed, consistent snapshot).
# Usage: DATABASE_URL=postgresql://… scripts/backup.sh [out-dir]      (docker: see docs/BACKUP_RESTORE.md)
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL required}"
OUT_DIR=${1:-backups}
mkdir -p "$OUT_DIR"
FILE="$OUT_DIR/tripsphere-$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_dump "${DATABASE_URL%%\?*}" --format=custom --compress=9 --no-owner --no-privileges --file "$FILE"
sha256sum "$FILE" > "$FILE.sha256"
# Keep the newest 14 dumps.
ls -1t "$OUT_DIR"/tripsphere-*.dump 2>/dev/null | tail -n +15 | while read -r old; do rm -f "$old" "$old.sha256"; done
echo "$FILE"
