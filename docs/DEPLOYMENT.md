# Betrieb auf einem Server (Hetzner, Deutschland)

Stand 14.12.2026. Alle produktiven Daten liegen in Deutschland (Hetzner-Rechenzentrum
Nürnberg oder Falkenstein). Buchungen nimmt ausschließlich Norman selbst vor.

## Bausteine

| Baustein | Zweck | Datei |
|---|---|---|
| App-Container | Server + Web-App (Node 22, unprivilegierter Benutzer) | `Dockerfile` |
| PostgreSQL 16 | Datenbank, nur intern erreichbar | `deploy/docker-compose.yml` |
| Caddy | HTTPS mit automatischem Let's-Encrypt-Zertifikat, Sicherheits-Header | `deploy/Caddyfile` |
| restic | verschlüsselte tägliche Backups auf die Storage Box | `deploy/backup.sh` |
| Wiederherstellungstest | spielt das neueste Backup in eine Wegwerf-Datenbank | `deploy/restore-test.sh` |
| Grundeinrichtung | Firewall (nur 22/80/443), Sicherheitsupdates, Docker, Backup-Timer | `deploy/setup-server.sh` |

## Was gebucht wird (Norman, nach Freigabe)

1. Hetzner Cloud Server **CPX12** (1 vCPU, 2 GB RAM, 40 GB), Standort Nürnberg oder Falkenstein, Ubuntu 24.04
   (die CX-Reihe ist in Deutschland seit 2026 nicht mehr bestellbar). Später bei Bedarf auf CPX22 vergrößern.
2. Hetzner-Server-Backups nicht nötig (eigene verschlüsselte Backups).
3. Hetzner **Storage Box BX11** (1 TB) für die verschlüsselten externen Backups, Standort Deutschland.
4. Eine Domain (z. B. bei Hetzner/konsoleH oder einem deutschen Registrar), mit einer Subdomain wie `orga.<domain>.de`, die auf die Server-IP zeigt.

## Einrichtung (macht Claude bzw. eine Remote-Control-Sitzung)

1. SSH-Schlüssel des Macs beim Server hinterlegen, Passwort-Login abschalten.
2. Repository nach `/opt/organisationsassistent` klonen.
3. `deploy/.env.example` nach `deploy/.env` kopieren, Domain eintragen, lange Zufallspasswörter erzeugen (`openssl rand -base64 32`). Das restic-Passwort zusätzlich sicher bei Norman aufbewahren (ohne es sind Backups nicht lesbar).
4. `sudo deploy/setup-server.sh`.
5. SSH-Schlüssel des Servers in der Storage Box hinterlegen (für `sftp:`-Backups).
6. `cd deploy && docker compose up -d --build`.
7. Erstes Konto anlegen: einmalig `ALLOW_REGISTRATION=true` setzen, registrieren, wieder auf `false` und `docker compose up -d`.
8. Passkey (Face ID / Touch ID) auf iPhone und Mac einrichten.
9. `sudo deploy/backup.sh` und danach `sudo deploy/restore-test.sh` ausführen. Erst wenn der Wiederherstellungstest erfolgreich war, gilt der Server als betriebsbereit.

## Updates

```
cd /opt/organisationsassistent && git pull && cd deploy && docker compose up -d --build
```

Datenbank-Migrationen laufen beim Start automatisch. Vor jedem Update wird ein Backup gemacht (`sudo deploy/backup.sh`).

## Spracheingabe auf dem Server

Whisper läuft zunächst weiter auf dem Mac. Für die Nutzung unterwegs (iPhone) wird
whisper.cpp mit einem kleineren Modell in das Server-Image aufgenommen, sobald der
Server läuft (CX23 reicht für kurze Diktate; längere Aufnahmen brauchen einige Sekunden).

## Bekannte Grenzen

- Virenscan (ClamAV) ist noch nicht aktiv; braucht ca. 1–1,5 GB RAM zusätzlich, eigene Freigabe.
- Dateien liegen unverschlüsselt auf der Serverplatte (Backups sind verschlüsselt). Verschlüsselung der Dateiablage ist geplant.
