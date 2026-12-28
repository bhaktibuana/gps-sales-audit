#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL belum diatur. Isi .env atau export DATABASE_URL terlebih dahulu." >&2
  exit 1
fi
if ! command -v pg_dump >/dev/null 2>&1; then
  echo "pg_dump tidak ditemukan. Install PostgreSQL client tools terlebih dahulu." >&2
  exit 1
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="$ROOT_DIR/backups/$STAMP"
STORAGE_DIR="${APP_DATA_DIR:-./storage}"
if [[ "$STORAGE_DIR" != /* ]]; then STORAGE_DIR="$ROOT_DIR/$STORAGE_DIR"; fi

mkdir -p "$BACKUP_DIR"
pg_dump --format=custom --no-owner --no-acl --file="$BACKUP_DIR/gps-audit.dump" "$DATABASE_URL"

paths=()
for directory in audits video-batches; do
  if [[ -d "$STORAGE_DIR/$directory" ]]; then paths+=("$directory"); fi
done
if (( ${#paths[@]} > 0 )); then
  tar -czf "$BACKUP_DIR/audit-storage.tar.gz" -C "$STORAGE_DIR" "${paths[@]}"
else
  echo "Folder audit/video storage belum ditemukan; hanya dump database yang dibuat." >&2
fi

cat > "$BACKUP_DIR/backup-info.txt" <<INFO
GPS Sales Audit backup
Created: $(date -Is)
Database dump: gps-audit.dump
Storage archive: $([[ -f "$BACKUP_DIR/audit-storage.tar.gz" ]] && echo audit-storage.tar.gz || echo not-created)
INFO

echo "Backup selesai: $BACKUP_DIR"
