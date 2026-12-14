# Changelog

## 0.5.0 – 14.12.2026 (Etappe 3: proaktive Organisation)
- 14-Tage-Planung: regelbasierte Vorschläge (volle Tage entlasten, Überfälliges neu planen, Zwischenreminder vor
  verbindlichen Fristen, fehlende Wiedervorlagen, lange nicht aktualisierte Vorgänge), Gegenüberstellung bisher/vorgeschlagen,
  Freigabe einzeln mit anpassbarem Termin, Ausführung nur nach Freigabe (Herkunft „gemeinsam“, veraltete Vorschläge
  schlagen sicher fehl), eigene Punkte, Notizen, dauerhaftes Planungsprotokoll; Planungstag und -uhrzeit einstellbar
- Erinnerungsdienst im Server (minütlich): fällige Aufgaben und Wiedervorlagen, Fristen 3 und 1 Tag vorher, Planung;
  keine Doppelten, Wiederholung und Höchstzahl einstellbar, Ruhezeiten, Erledigung erst durch Bearbeitung
- Web-Push mit neutralem Text auf iPhone (Home-Bildschirm-App) und Mac, Testnachricht, Geräteverwaltung,
  In-App-Liste „Erinnerungen“ als Alternative

## Server-Betrieb (14.12.2026)
- Server-Betrieb vorbereitet: Dockerfile, docker-compose mit PostgreSQL und Caddy (HTTPS), Firewall-Grundeinrichtung,
  tägliche verschlüsselte Backups (restic, Storage Box), Wiederherstellungstest, Anleitung docs/DEPLOYMENT.md
- Server läuft bei Hetzner (Nürnberg) unter vorläufiger Adresse mit HTTPS; Registrierung gesperrt
- Spracherkennung im Server-Image (whisper.cpp, Modell small), `deploy/setup-speech.sh`; WHISPER_THREADS

## 0.4.0 – 14.12.2026
- Dokumente (Upload, Vorschau, Suche im Inhalt, Umbenennen, Kategorien, Löschen)
- PDF-Export eines Vorgangs mit Historie
- Anmeldung mit Touch ID / Face ID (Passkeys)
- Einstellungen für Standard-Wiedervorlagen

## 0.3.0 – 14.12.2026
- Stand dokumentieren und eigene Wiedervorlage je Aufgabe (ohne Abschluss), Notizen an Aufgaben

## 0.2.0 – 14.12.2026
- Start als Mac-App ohne Terminal (Hintergrunddienst + Dock)
- Spracheingabe mit lokalem Whisper (Schnellerfassung, Notizen)

## 0.1.0 – 14.12.2026
- Erste Version: Fundament (Datenmodell, Anmeldung, Arbeitsbereiche, Rechte, Historie) und
  Organisationskern (Vorgänge, Aufgaben, Fristen, Wiedervorlagen, Ansprechpartner, Eingangskorb,
  Suche, Tagescockpit) als PWA.
