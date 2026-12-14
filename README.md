# Organisationsassistent

Persönlicher, proaktiver Organisationsassistent für private und geschäftliche Vorgänge, Aufgaben,
Wiedervorlagen, Fristen und Ansprechpartner. Läuft als installierbare Web-App (PWA) auf iPhone und Mac
mit gemeinsamer Datenbasis.

> **Entwicklungsstand:** Etappe 1 (Fundament + Organisationskern). Nur mit **synthetischen Testdaten** verwenden,
> bis Hosting, Backups und Datenschutz freigegeben sind. Details: [STATUS.md](STATUS.md).

## Schnellstart (lokal auf dem Mac)

Voraussetzungen: [Node.js 22+](https://nodejs.org) und [Docker Desktop](https://www.docker.com/products/docker-desktop/)
(für die Datenbank).

```bash
cp .env.example .env          # Konfiguration anlegen
docker compose up -d          # PostgreSQL starten
npm install                   # Abhängigkeiten installieren
npm run seed                  # Datenbank einrichten + synthetische Demodaten
npm run dev                   # Server (Port 3000) + Web-App (Port 5173) starten
```

Dann im Browser <http://localhost:5173> öffnen und anmelden mit
`demo@example.test` / `demo-passwort-123`.

**Auf dem iPhone testen:** iPhone und Mac im selben WLAN, dann `npm run dev -- --host` bzw. die
Netzwerkadresse aus der Vite-Ausgabe in Safari öffnen. (Push und „Zum Home-Bildschirm“ erfordern
später HTTPS, d. h. das gehostete System.)

## Als App auf dem Mac (ohne Terminal)

Einmalig `./scripts/install-mac-app.sh` ausführen. Danach läuft die App nach jedem Anmelden automatisch
im Hintergrund unter <http://localhost:3000>. In Safari diese Adresse öffnen und **Ablage → Zum Dock hinzufügen**
wählen: Dann startet sie wie jede andere App aus dem Dock. Entfernen: `./scripts/uninstall-mac-app.sh`.
Nach einem Update (`git pull`) das Installationsskript erneut ausführen.

## Spracheingabe einrichten (Mac)

`./scripts/setup-speech-mac.sh` installiert whisper.cpp und ffmpeg und lädt ein deutschfähiges Modell (ca. 550 MB).
Die Erkennung läuft vollständig lokal. Danach erscheint in der Schnellerfassung und bei Notizen der Knopf „Sprechen“.

## Produktionsähnlicher Start

```bash
npm run build && npm start    # Server liefert API und gebaute Web-App auf Port 3000 aus
```

## Tests

```bash
npm test                      # API-Tests gegen die Testdatenbank orga_test + Typprüfung der Web-App
```

## Dokumentation

| Datei | Inhalt |
|---|---|
| [REQUIREMENTS.md](REQUIREMENTS.md) | Anforderungen kompakt, mit Umsetzungsstand |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Architekturentscheidung, Aufbau, EU-Konzept |
| [docs/DATA-MODEL.md](docs/DATA-MODEL.md) | Datenmodell |
| [docs/COSTS.md](docs/COSTS.md) | Kostenschätzung mit Annahmen |
| [ROADMAP.md](ROADMAP.md) | Etappenplan |
| [STATUS.md](STATUS.md) | Was implementiert, getestet, offen oder blockiert ist |
| [SECURITY.md](SECURITY.md) | Sicherheitskonzept, Bedrohungsmodell |
| [CHANGELOG.md](CHANGELOG.md) | Änderungen je Version |
| [CLAUDE.md](CLAUDE.md) | Hinweise für Entwicklungssitzungen |
