#!/bin/bash
# Wiederherstellungstest: holt das neueste Backup und spielt es in eine
# WEGWERF-Datenbank ein (der laufende Betrieb wird nicht verändert).
set -euo pipefail
cd "$(dirname "$0")"
set -a; source .env; set +a
WORK=$(mktemp -d); NAME=orga-restore-test-$$
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
restic restore latest --tag orga --target "$WORK"
DUMP=$(find "$WORK" -name 'orga-*.dump' | head -1)
FILES=$(find "$WORK" -type d -name files | head -1)
docker run -d --name "$NAME" -e POSTGRES_PASSWORD=test postgres:16 >/dev/null
until docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
sleep 2
docker exec -i "$NAME" pg_restore -U postgres -d postgres --no-owner < "$DUMP"
docker exec "$NAME" psql -U postgres -tAc \
  "select 'Vorgänge: '||(select count(*) from cases)||', Aufgaben: '||(select count(*) from tasks)||', Dokumente: '||(select count(*) from documents)||', Historie: '||(select count(*) from change_events)"
echo "Dateien im Backup: $(find "$FILES" -type f | wc -l)"
echo "Wiederherstellungstest erfolgreich."
