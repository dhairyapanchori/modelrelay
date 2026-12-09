#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 <backup-file.dump> [target-db]" >&2
  exit 1
fi

BACKUP_FILE="$1"
TARGET_DB="${2:-modelrelay_restore_verify}"
CONTAINER_NAME="${POSTGRES_CONTAINER:-modelrelay-postgres}"
PG_USER="${POSTGRES_USER:-modelrelay}"

if [ ! -s "$BACKUP_FILE" ]; then
  echo "Backup file does not exist or is empty: ${BACKUP_FILE}" >&2
  exit 1
fi

echo "Creating clean verification database '${TARGET_DB}'..."
docker exec "$CONTAINER_NAME" psql -U "$PG_USER" -d postgres -c "DROP DATABASE IF EXISTS \"${TARGET_DB}\";"
docker exec "$CONTAINER_NAME" psql -U "$PG_USER" -d postgres -c "CREATE DATABASE \"${TARGET_DB}\";"

echo "Restoring '${BACKUP_FILE}' into '${TARGET_DB}'..."
docker exec -i "$CONTAINER_NAME" pg_restore -U "$PG_USER" -d "$TARGET_DB" --no-owner --no-privileges < "$BACKUP_FILE"

echo "Restore completed into verification database '${TARGET_DB}'."
