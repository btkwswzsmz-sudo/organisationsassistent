# Changelog

## Unveröffentlicht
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
