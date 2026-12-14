#!/bin/bash
# Tägliches verschlüsseltes Backup (Datenbank + Dokumente) mit restic auf die Storage Box (EU).
# Aufruf per systemd-Timer als root im Ordner deploy/. Prüft danach die Integrität und meldet
# das Ergebnis an die App (Anzeige unter „Mehr“, Warnung bei Fehlschlag).
set -euo pipefail
cd "$(dirname "$0")"
set -a; source .env; set +a

report() { # $1 = true|false
  docker compose exec -T db psql -U orga -q -c "
    INSERT INTO server_keys (name, value) VALUES ('backup_status',
      jsonb_build_object('ok', $1, 'at', now(), 'lastOkAt', CASE WHEN $1 THEN to_jsonb(now()) ELSE NULL END))
    ON CONFLICT (name) DO UPDATE SET value = jsonb_build_object('ok', $1, 'at', now(),
      'lastOkAt', CASE WHEN $1 THEN to_jsonb(now()) ELSE server_keys.value->'lastOkAt' END);" >/dev/null 2>&1 || true
}
trap 'report false' ERR

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
docker compose exec -T db pg_dump -U orga --format=custom orga > "$WORK/orga-$STAMP.dump"
docker compose cp app:/data/files "$WORK/files"
restic snapshots >/dev/null 2>&1 || restic init
restic backup --tag orga "$WORK"
restic forget --tag orga --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
restic check --read-data-subset=5%
report true
echo "Backup $STAMP erfolgreich"
