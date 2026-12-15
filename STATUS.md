# Status (15.12.2026, Version 0.13.1)

## Implementiert und automatisiert getestet (78 API-Tests grün, dazu 1 Test gegen echten IMAP-Server mit `MAIL_TEST_IMAP`)

## Code-Prüfung 15.12.2026 (Wunsch Norman)
- Unabhängige Prüfung des Umbaus 0.8–0.13: keine kritischen Fehler; Grundregeln (KI nur mit Freigabe, Fristen nie
  automatisch, neutrale Inhalte) eingehalten. Alle gefundenen Schwachstellen in 0.13.1 behoben (siehe CHANGELOG),
  mit neuen Tests. Beim Einspielen läuft Migration 013 (Reihenfolge je Person). Noch nicht auf dem Server.

## Umbau auf To-do-Liste (Wunsch vom 15.12.2026, 5 Etappen)
- ✅ Etappe 1: Startseite = To-do-Liste (nur Überschriften, per Ziehen sortierbar, Maus/Finger/Pfeiltasten),
  Wiedervorlage mit Datum/Uhrzeit und Art (Rückfrage, E-Mail, Abarbeiten, eigene Notiz), Push zur Wiedervorlage
- ✅ Etappe 2: Detailseite mit Dokumentationsverlauf (Datum/Uhrzeit automatisch), Anhänge fest je Eintrag,
  Sammelansicht „Alle Anhänge“, Erledigt → Archiv (mit Rückgängig), Löschen, Historie
- Oberfläche sagt „Aufgaben“ statt „To-dos“ (Wunsch Norman); frühere Aufgaben im Inneren heißen „Teilaufgaben“.
- Technisch: Ein To-do (Oberfläche: Aufgabe) ist ein Vorgang (`cases`), Migration 007 übernimmt offene Aufgaben ohne Vorgang als eigene
  To-dos und die nächste Fälligkeit als Wiedervorlage. Fristen bleiben unverändert an den Aufgaben und werden im
  To-do angezeigt. Bisherige Ansichten (Tagescockpit, Planung, Vorgänge, Warteliste) bleiben über „Mehr“ erreichbar.
- Versionen 0.8.0 und 0.9.0 nur lokal getestet (Browser Mac und iPhone 13, auch Ziehen per Touch), noch nicht auf dem Server.
- ✅ Etappe 3: Überblick (Überwachung offener Aufgaben mit Grenze), 7 Farbwelten mit Hintergrund (v0.9.0)
- ✅ Spracherkennung beschleunigt (kostenlos): AVX2-Build, Modell bleibt geladen, Vorladen bei Aufnahmestart.
  Wirkung wird beim Einspielen mit `deploy/bench-speech.sh` vorher/nachher gemessen. Falls nicht schnell genug:
  größerer Server oder AWS Transcribe Frankfurt (kostet, nur mit Zustimmung).
- ✅ Etappe 4: KI-Zusammenfassung (mit/ohne Anhänge, gespeichert), Durchsprache 3/7/10/14 Tage mit Themenwahl
  (v0.10.0, mit KI-Attrappe getestet; echte KI wartet auf AWS-Freischaltung)
- ✅ Etappe 5, Teil 1: Kalender-Abo (ICS), neutral oder mit Titeln (v0.11.0)
- ✅ Etappe 5, Teil 2: E-Mail-Eingang per IMAP aus eigenem Ablage-Postfach (Entscheidung Norman 15.12.: eigene
  Domain, eigenes Postfach), Zuordnung nur per Hand (v0.12.0, getestet mit lokalem Dovecot). Löschen im E-Mail-Eingang löscht auch auf dem
  Mailserver inkl. Papierkorb (v0.12.1, Wunsch Norman). Beim Einspielen
  `MAIL_SECRET_KEY` erzeugen (docs/DEPLOYMENT.md). Zugangsdaten gibt Norman selbst in der App ein.
- Server läuft noch mit 0.7.0; 0.8.0–0.12.0 warten auf Normans „ja, einspielen“.

## Etappe 4 (in Arbeit)
- ✅ Assistentin (Text + Spracheingabe + Vorlesen), Vorschläge nur mit Freigabe, Tagesgrenze. Getestet mit einer
  KI-Attrappe (API-Tests und Browser Mac/iPhone). Version 0.6.0 läuft auf dem Server; 0.7.0 noch nicht.
- ⏳ Live-Betrieb: Norman legt AWS-Konto an (Frankfurt, Budget 30 €, Claude-Zugang, Bedrock-API-Schlüssel);
  Schlüssel kommt über den Schlüsselbund des Macs in `deploy/.env` (`AI_PROVIDER=bedrock`).
- ✅ Freihändiger Gesprächsmodus mit Satz-für-Satz-Vorlesen und Datenstrom (v0.13.0, mit Test-KI und
  künstlichem Mikrofon geprüft; echter Test wartet auf AWS-Freischaltung)
- ○ Optional: Live-Spracherkennung (AWS Transcribe Frankfurt, kostet) – nur mit Zustimmung
- ○, Vorschläge aus der Assistentin in der 14-Tage-Planung


## Version 0.6.0: alle 25 Punkte des Testberichts behoben (noch nicht auf dem Server)
- Details im CHANGELOG. Browser-Test (Mac-Größe und iPhone 13) für Schnellerfassung, Eingangskorb mit Rückgängig,
  neuer Vorgang aus Eingangskorb, Notiz im Vorgang, Live-Suche, Einstellungen, Export, abgelaufene Anmeldung und
  Offline-Betrieb ohne Fehler durchgelaufen.
- Offen beim Verantwortlichen (Norman): AV-Vertrag mit Hetzner abschließen; optional Snapshots der Storage Box
  aktivieren (Schutz der Backups, falls der Server kompromittiert würde)

- Registrierung/Anmeldung (Argon2id, sichere Sitzungs-Cookies, Rate-Limit, Schutz vor Fremd-Ursprung)
- Getrennte Bereiche privat/geschäftlich/gemeinsam; private Bereiche nicht teilbar; Rollen
  Eigentümer/Admin/Bearbeiter/Leser; letzter Eigentümer geschützt
- Mandantentrennung: fremde Vorgänge weder lesbar, änderbar, verknüpfbar noch in der Suche
- Vorgänge mit Status-Lebenszyklus, Notizen/Gesprächsergebnisse, Ansprechpartner, Verknüpfungen
- Konflikterkennung bei parallelen Änderungen (iPhone/Mac)
- Unveränderliche Historie mit Herkunft und Gründen
- Aufgaben: Typen, Status, Zeitfenster, Wiederholung (sommerzeitfest), Warteliste
- Verbindliche Fristen: Verschieben gesperrt, Änderung nur mit Bestätigung + Grund
- Regelbasierte Wiedervorlage-Vorschläge aus Rückfrageintervallen (Median) bzw. Standardintervall,
  Wochenende und nahe Fristen berücksichtigt
- Tagescockpit mit aktiven Nachfragen, Überfälligem, Fristen, Vorgängen ohne Wiedervorlage
- Eingangskorb mit Zuordnung (Notiz/Aufgabe), deutsche Volltextsuche

## Neu am 14.12.2026
- Mac: App startet als Hintergrunddienst (LaunchAgent) und lässt sich über Safari ins Dock legen
  (`scripts/install-mac-app.sh`)
- Spracheingabe in Schnellerfassung und Notizen: Aufnahme im Browser, Umwandlung mit whisper.cpp auf dem
  eigenen Server, Text vor dem Speichern bearbeitbar, Audio wird sofort gelöscht (getestet mit Ersatzprogrammen;
  echte Erkennung auf dem Mac nach `scripts/setup-speech-mac.sh`). Ohne Einrichtung bleibt der Knopf ausgeblendet.

- „Stand & Wiedervorlage“ an jeder Aufgabe: Notiz dokumentieren (auch per Sprache), Status setzen und eigene
  Wiedervorlage mit Uhrzeit (Schnellwahl z. B. „Heute 12:00“), ohne abzuschließen. Verbindliche Fristen bleiben
  unverändert. Die Notiz erscheint an der Aufgabe und im Vorgang. Nach Ablauf der Wiedervorlage fragt „Heute“ nach.

## Etappe 2 (in Arbeit)
- ✅ Dokumente: Upload (mehrere, max. 50 MB), Typprüfung am Inhalt, optionale Virenprüfung (ClamAV, sonst
  sichtbar „nicht virengeprüft“), Vorschau (PDF, Bild, Audio, Text), Download, Umbenennen, Kategorie, Löschen
  (hochladende Person oder Admin), Volltextsuche in PDF/Word/Text, Historie
- ✅ PDF-Export eines Vorgangs mit Aufgaben, Notizen, Ansprechpartnern, Dokumentenliste und Historie
- ✅ Passkeys (Touch ID / Face ID): einrichten, anmelden, entfernen. E2E mit virtuellem Authenticator geprüft und
  von Norman am 14.12.2026 mit echter Touch ID am Mac bestätigt
- ✅ Einstellungen: Standard-Wiedervorlageintervalle je Priorität
- ✅ Server-Paket für Hetzner vorbereitet (Docker, HTTPS über Caddy, Firewall, verschlüsselte Backups mit
  restic, Wiederherstellungstest), siehe docs/DEPLOYMENT.md. Produktionsmodus lokal geprüft; Docker-Build konnte
  in der Entwicklungsumgebung wegen Netzsperren nicht vollständig laufen, Prüfung erfolgt auf dem Server
- ✅ Server CPX12 bei Hetzner (Nürnberg) läuft seit 14.12.2026 unter https://178-104-22-211.sslip.io (vorläufig,
  ohne eigene Domain): Firewall, nur Schlüssel-Login, automatische Sicherheitsupdates, HTTPS. iPhone und Mac
  nutzen dieselben Daten
- ✅ Spracherkennung auf dem Server (whisper.cpp, Modell small, 1 Thread)
- ✅ Tägliche verschlüsselte Backups (restic) auf Hetzner Storage Box, 03:15 UTC; Wiederherstellungstest am
  14.12.2026 erfolgreich
- ⏳ Eigene Domain (optional; beim Wechsel müssen Passkeys neu eingerichtet werden)
- ⏳ Einladungen per E-Mail (braucht E-Mail-Versanddienst), Verschlüsselung der Dateiablage auf dem Server

## Etappe 3 (proaktive Organisation)
- ✅ 14-Tage-Planung mit Vorschlägen, Gegenüberstellung, Freigabe und Planungsprotokoll (E2E im Browser geprüft)
- ✅ Erinnerungsdienst, Ruhezeiten, Wiederholung, In-App-Erinnerungen
- ✅ Web-Push mit neutralem Text (Zustellung über Apple/Google laut Freigabe vom 14.12.2026);
  echte Zustellung auf iPhone/Mac muss nach dem Einspielen auf dem Server geprüft werden
- ⏳ Feiertage/Urlaub in der Planung, Zeitbedarfe, Delegationsvorschläge, Planung per Text/Audio (mit Etappe 4)
- ⏳ Kalenderkonflikte (Etappe 6, Kalenderanbindung)

## Implementiert, manuell geprüft
- Web-App (PWA) für iPhone und Mac: Heute, Themen, Vorgangsdetail, Eingangskorb, Warteliste,
  Ansprechpartner, Suche, Arbeitsbereiche/Mitglieder, Schnellerfassung, hell/dunkel.
  Rauchtest in Headless-Chrome (iPhone-13-Ansicht und Desktop).

## Noch nicht vorhanden (bewusst, nicht simuliert)
- Planung und Assistent sind als „noch nicht verfügbar“ gekennzeichnet
- Echtzeitgespräche, Sprachausgabe, Push, KI, Kalender, Backups, Hosting
- Echte iPhone-Prüfung (Safari/Home-Bildschirm) steht aus

## Extern blockiert / Entscheidungen offen
- GitHub-Konto noch nicht verbunden (Repo kann erst danach angelegt werden)
- Hosting-Konto (Vorschlag Hetzner) und KI-Anbieter: Entscheidung durch Auftraggeber

## Bekannte Einschränkungen
- Mitglieder können nur hinzugefügt werden, wenn sie bereits registriert sind
- Registrierung ist offen (in Produktion `ALLOW_REGISTRATION=false` setzen)
- 4 „moderate“ npm-audit-Meldungen betreffen nur das Build-Werkzeug workbox-build (nicht im Betrieb)
