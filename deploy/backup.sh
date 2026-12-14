#!/bin/bash
# Tägliches verschlüsseltes Backup (Datenbank + Dokumente) mit restic auf die Storage Box (EU).
# Aufruf per systemd-Timer/cron als root im Ordner deploy/. Prüft danach die Integrität.
set -euo pipefail
cd "$(dirname "$0")"
set -a; source .env; set +a
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
docker compose exec -T db pg_dump -U orga --format=custom orga > "$WORK/orga-$STAMP.dump"
docker compose cp app:/data/files "$WORK/files"
restic snapshots >/dev/null 2>&1 || restic init
restic backup --tag orga "$WORK"
restic forget --tag orga --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
restic check --read-data-subset=5%
echo "Backup $STAMP erfolgreich"
