# Architektur

## Plattformentscheidung: PWA zuerst

| Kriterium | Native iOS + Web | Plattformübergreifend (React Native/Flutter) | **PWA (gewählt)** | Hybrid (PWA + Capacitor-Hülle) |
|---|---|---|---|---|
| iPhone + Mac-Browser aus einer Codebasis | nein (2×) | teilweise (Web schwächer) | **ja** | ja |
| Push | ja | ja | ja, ab iOS 16.4 nur als installierte Home-Bildschirm-App | ja |
| Echtzeit-Audio (WebRTC/WebSocket) | ja | ja | ja (Safari, Mikrofonfreigabe pro Sitzung) | ja |
| Face ID / Touch ID | ja | ja | ja, über **Passkeys/WebAuthn** | ja |
| Anrufähnliche Einladung (CallKit) | ja | ja | **nein** → Push mit Gesprächsstart nach Antippen | ja (mit Hülle) |
| Offline | voll | voll | Grundgerüst offline, Daten online | wie PWA |
| Kosten / Wartung | hoch, Apple-Konto nötig | mittel | **niedrig**, kein App-Store | mittel |
| Anbieterabhängigkeit | Apple | gering | **gering** | gering |

**Begründung:** Eine PWA deckt die Kernanforderungen (gemeinsame Datenbasis, Push, Biometrie via Passkey,
Echtzeit-Audio im Browser) mit einer Codebasis und ohne App-Store ab. Einzige echte Lücke sind
anrufähnliche Einladungen (CallKit). Der Master-Prompt erlaubt dafür ausdrücklich Push mit unmittelbarem
Gesprächsstart. Falls später nötig, kann dieselbe Web-App ohne Neuentwicklung in eine native
Capacitor-Hülle verpackt werden (dann Apple-Entwicklerkonto, 99 €/Jahr).

**Früh praktisch zu prüfen (Etappe 3/4):** Web-Push auf installierter iPhone-PWA, Mikrofon/AirPods in
Safari-PWA, Passkey-Anmeldung mit Face ID, Verhalten im Hintergrund.

## Aufbau

```
server/   Node.js 22 + TypeScript, Fastify (API), PostgreSQL 16 (postgres.js, SQL-Migrationen), zod (Validierung)
web/      React 19 + Vite + vite-plugin-pwa, TanStack Query, React Router
```

- **Modular:** Routen je Fachbereich (`server/src/routes/*`), zentrale Querschnittsmodule:
  `access.ts` (Rechte), `history.ts` (Änderungsverlauf/Herkunft), `crud.ts` (versionierte Updates),
  `followup.ts` (regelbasierte Wiedervorlage-Vorschläge), `time.ts` (Zeitzonen/Sommerzeit).
- **Organisation ohne KI:** Tagescockpit, Nachfragen, Wiedervorlage-Vorschläge und Wiederholungen sind
  regelbasiert und laufen ohne KI-Dienst. Die KI wird später als austauschbarer Adapter ergänzt.
- **Rechte serverseitig:** Jede Abfrage prüft die Mitgliedschaft im Arbeitsbereich (`requireRole`,
  `loadScoped`, `memberWorkspaceIds`); Listen und Suche filtern auf berechtigte Bereiche.
  Nichtmitglieder erhalten 404 (keine Existenzpreisgabe).
- **Parallele Änderungen:** Optimistische Sperre über `version`-Spalte; Konflikt → HTTP 409 mit aktuellem Stand.
- **Historie:** Tabelle `change_events` ist per Trigger nur anhängbar und erfasst Herkunft
  (benutzer/ki/gemeinsam/system), Initiator, Freigebenden, Ausführenden, Zeitpunkte, vorher/nachher, Grund.
  Die Felder für KI-Vorschläge und Freigaben (Etappe 4) sind bereits vorgesehen.
- **Verbindliche Fristen:** Können nicht per „Verschieben“ geändert werden; eine Datumsänderung erfordert
  ausdrückliche Bestätigung und Begründung und wird als `deadline_change` protokolliert.
- **Zeit:** Speicherung in UTC (`timestamptz`), Kalenderlogik in der Zeitzone des Benutzers
  (Standard `Europe/Berlin`), getestet über die Sommerzeitumstellung.

## EU-Datenhaltung (Konzept, vor Produktivbetrieb umzusetzen)

| Komponente | Vorschlag | Region | Status |
|---|---|---|---|
| App-Server + PostgreSQL | Hetzner Cloud CPX12 | Deutschland (Nürnberg) | ✅ in Betrieb seit 14.12.2026 |
| Dateien | Volume auf dem App-Server | Deutschland | ✅ (Verschlüsselung der Ablage geplant) |
| Backups | restic, verschlüsselt, Hetzner Storage Box BX11 | Deutschland | ✅ täglich, Wiederherstellung getestet |
| Web-Push | Push-Dienst des Browsers (Apple, Google, Mozilla, Microsoft); Nachricht Ende-zu-Ende verschlüsselt (RFC 8291), enthält nur einen neutralen Satz und einen Link | **Drittland möglich** (Zustellung) | ✅ von Norman am 14.12.2026 so freigegeben |
| Spracheingabe (Transkription) | **whisper.cpp auf dem eigenen Server** (jetzt Mac, später Server in DE); Audio wird nach Umwandlung gelöscht | lokal / Deutschland | ✅ entschieden 14.12.2026 |
| KI-Assistentin | Claude über Amazon Bedrock, Region eu-central-1 (Frankfurt), regionaler Endpunkt | EU | Entschieden 14.12.2026 (Norman); nur Text der Anfrage, kein Training |
| Sprachausgabe (Vorlesen) | Stimme des eigenen Geräts (Web Speech API) | bleibt auf dem Gerät | keine Übertragung |
| Sprachausgabe (weibliche Stimme) | Systemstimmen des Geräts (z. B. deutsche Frauenstimme in macOS/iOS), lokal | Gerät | geplant Etappe 4 |

Grundsatz: EU-Hosting allein belegt keine EU-Verarbeitung. Vor jeder Integration werden Datenflüsse,
Regionen und Unterauftragnehmer dokumentiert und dir zur Entscheidung vorgelegt.

## KI-Assistentin (ab 0.7.0)
- `server/src/ai/provider.ts`: austauschbarer Anbieter (derzeit Amazon Bedrock, nur EU-Regionen erlaubt). Ohne
  `AI_PROVIDER` ist die Assistentin aus; alle übrigen Funktionen laufen ohne KI.
- `server/src/ai/assistant.ts`: Gesprächsschleife mit Werkzeugen. Lese-Werkzeuge rufen die normalen API-Routen
  mit der Sitzung der Person auf (gleiche Rechte, gleiche Mandantentrennung). Schreibende Werkzeuge erzeugen nur
  Einträge in `assistant_proposals`; ausgeführt wird erst nach „Übernehmen“ (Historie: Herkunft `ki`, Freigabe
  durch die Person). Verbindliche Fristen sind über die Assistentin nicht änderbar.
- Modell: Claude Opus 5.5 (`anthropic.claude-opus-5-5`, über `AI_MODEL` änderbar), geringe Denktiefe für kurze
  Antwortzeiten, Prompt-Caching für den festen Teil der Anweisungen. Tagesgrenze je Person (`ai_usage`).
- Ablehnungen des Modells (`stop_reason: refusal`) werden als kurze Meldung angezeigt; ein automatischer
  Rückfall auf ein anderes Modell ist bewusst nicht eingebaut (in einem Organisationsassistenten kaum relevant).
- Sprache: Eingabe über Whisper auf dem eigenen Server, Ausgabe mit einer weiblichen deutschen Gerätestimme.
