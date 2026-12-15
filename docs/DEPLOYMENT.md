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
2. Code nach `/opt/organisationsassistent` übertragen (siehe „Updates“).
3. `deploy/.env.example` nach `deploy/.env` kopieren, Domain eintragen, lange Zufallspasswörter erzeugen (`openssl rand -base64 32`). Das restic-Passwort zusätzlich sicher bei Norman aufbewahren (ohne es sind Backups nicht lesbar).
4. `sudo deploy/setup-server.sh`.
5. SSH-Schlüssel des Servers (`/root/.ssh/storagebox`) beim Anlegen der Storage Box auswählen. In `/root/.ssh/config`
   einen Eintrag `Host storagebox` (HostName uXXXXXX.your-storagebox.de, User uXXXXXX, Port 22 für SFTP,
   IdentityFile /root/.ssh/storagebox) anlegen und `RESTIC_REPOSITORY=sftp:storagebox:backups/orga` setzen.
6. `cd deploy && docker compose up -d --build`.
7. Erstes Konto anlegen: einmalig `ALLOW_REGISTRATION=true` setzen, registrieren, wieder auf `false` und `docker compose up -d`.
8. Passkey (Face ID / Touch ID) auf iPhone und Mac einrichten.
9. `sudo deploy/backup.sh` und danach `sudo deploy/restore-test.sh` ausführen. Erst wenn der Wiederherstellungstest erfolgreich war, gilt der Server als betriebsbereit.

## Updates

Der Server hat keinen GitHub-Zugang; der Code wird vom Mac übertragen:

```
git archive --format=tar HEAD | ssh -i ~/.ssh/orga_hetzner root@<server-ip> 'tar -x -C /opt/organisationsassistent'
ssh -i ~/.ssh/orga_hetzner root@<server-ip> 'cd /opt/organisationsassistent/deploy && docker compose up -d --build'
```

`deploy/.env` und `deploy/models/` bleiben dabei erhalten.
Wurde `deploy/Caddyfile` geändert (z. B. 0.13.0), danach `docker compose restart caddy` ausführen.

Datenbank-Migrationen laufen beim Start automatisch. Vor jedem Update wird ein Backup gemacht (`sudo deploy/backup.sh`).

Nach dem Update auf 0.6.0 einmal `deploy/backup.sh` ausführen: ab dieser Version meldet das Skript sein Ergebnis an
die App (Anzeige unter „Mehr“ → Datensicherung, Warnung bei Fehlschlag).

## Spracheingabe auf dem Server

Das Image enthält whisper.cpp (v1.9.6) und ffmpeg. Einmalig `sudo deploy/setup-speech.sh` ausführen:
lädt das Modell `ggml-small-q5_1.bin` (ca. 190 MB, gute deutsche Erkennung, passt auf CPX12) nach
`deploy/models/`, trägt `WHISPER_MODEL`, `WHISPER_LANG=de` und `WHISPER_THREADS` in `.env` ein und startet neu.
Ab 0.9.0 wird whisper.cpp mit AVX2/FMA gebaut und das Modell bleibt in einem lokalen `whisper-server`
(nur 127.0.0.1 im Container) geladen; er startet beim Beginn einer Aufnahme und beendet sich nach
`WHISPER_IDLE_MINUTES` (Standard 30). Abschalten mit `WHISPER_SERVER_CMD=off`. Messen: `deploy/bench-speech.sh`.
Audio wird nur kurz im Container verarbeitet und sofort gelöscht. Schnelleres, ungenaueres Modell:
`deploy/setup-speech.sh base`.

## E-Mail-Abruf (ab 0.12.0)

Einmalig einen Schlüssel für die verschlüsselte Ablage der Postfach-Passwörter erzeugen und neu starten:

```
cd /opt/organisationsassistent/deploy
grep -q '^MAIL_SECRET_KEY=' .env || echo "MAIL_SECRET_KEY=$(openssl rand -base64 32)" >> .env
docker compose up -d
```

Der Schlüssel steht nur in `deploy/.env`, nicht in der Datenbank. Ohne ihn ist der E-Mail-Abruf aus (die App
zeigt das unter „Mehr“ an). Wird er geändert, muss das Postfach-Passwort in der App neu eingegeben werden.
Das Postfach selbst richtet die Person in der App unter „Mehr → E-Mail-Postfach“ ein (IMAP mit TLS, Port 993).
Die App markiert abgerufene Mails als gelesen. Nur Mails, die die Person im E-Mail-Eingang löscht, werden auch auf dem
Mailserver endgültig gelöscht (abgerufener Ordner und Papierkorb, Abgleich über UID und Message-ID; bei Fehlern
automatisch erneut, bis zu 10 Versuche). Abruf alle `MAIL_CHECK_MINUTES` (Standard 5).

## Bekannte Grenzen

- Virenscan (ClamAV) ist noch nicht aktiv; braucht ca. 1–1,5 GB RAM zusätzlich, eigene Freigabe.
- Dateien liegen unverschlüsselt auf der Serverplatte (Backups sind verschlüsselt). Verschlüsselung der Dateiablage ist geplant.
