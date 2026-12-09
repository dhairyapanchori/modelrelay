#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-./backups}"
CONTAINER_NAME="${POSTGRES_CONTAINER:-modelrelay-postgres}"
PG_USER="${POSTGRES_USER:-modelrelay}"
PG_DB="${POSTGRES_DB:-modelrelay}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/modelrelay_${PG_DB}_${TIMESTAMP}.dump"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

echo "Creating PostgreSQL custom-format backup at ${OUT_FILE}..."
docker exec "$CONTAINER_NAME" pg_dump -U "$PG_USER" -d "$PG_DB" -Fc > "$OUT_FILE"
chmod 600 "$OUT_FILE"

if [ ! -s "$OUT_FILE" ]; then
  echo "Backup failed: output file is empty" >&2
  exit 1
fi

echo "Backup created and verified non-empty: ${OUT_FILE}"
