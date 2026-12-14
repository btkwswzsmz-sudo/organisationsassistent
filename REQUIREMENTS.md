# Anforderungen (kompakt, Quelle: Master-Prompt 4.1)

Legende: ✅ umgesetzt (Etappe 1) · 🟡 teilweise · ⏳ geplant

| # | Bereich | Kernanforderung | Stand |
|---|---|---|---|
| 01 | Vision | Nutzbare App; Organisation funktioniert ohne KI | 🟡 Kern ohne KI läuft |
| 02 | Plattform | iPhone + Mac-Browser, gemeinsame Daten, begründete Architektur | ✅ PWA, siehe ARCHITECTURE.md |
| 03 | Bereiche & Rechte | privat/geschäftlich/gemeinsam, Gesamtübersicht, Rollen, serverseitige Rechte | ✅ (Einladung per E-Mail ⏳) |
| 03 | Anmeldung | Passwort ✅, Passkeys/Face ID/Touch ID ✅, MFA für Admins ⏳ | 🟡 |
| 04 | Vorgänge | alle Felder, Verknüpfungen, Abschluss/Archiv/Reaktivierung, Historie | ✅ inkl. Dokumente und PDF-Export |
| 04 | Ansprechpartner | zentral, mehrere Vorgänge, offene Rückfragen | ✅ |
| 04 | Suche | berechtigungsabhängige Volltextsuche | ✅ Vorgänge, Aufgaben, Notizen, Kontakte, Dokumentinhalte |
| 05 | Aufgaben | 3 Typen, 7 Status, Zeitfenster, Wiederholung, Abhängigkeit, Warteliste | ✅ |
| 05 | Fristen | verbindliche Fristen nie automatisch verschieben | ✅ |
| 05 | Nachfragen | nach Zeitfenster aktiv nachfragen, Stand wählen, verschieben, Ergebnis | ✅ im Cockpit und per Push |
| 05 | Wiedervorlage-Vorschläge | aus Historie/Intervallen, begründet, bestätigen/ändern/ablehnen | ✅ regelbasiert |
| 06 | Schnellerfassung | Text ✅, Eingangskorb ✅, Sprache ✅ (Whisper lokal), Dateien ✅, KI-Erkennung ⏳ | 🟡 |
| 07 | Tagescockpit | priorisiert, Nachfragen, Überfälliges, Fristen, Wartendes | ✅ |
| 07 | 14-Tage-Forecast | interaktive Planung mit Protokoll | ✅ regelbasiert (Bildschirm); Text/Audio und Kalenderkonflikte folgen mit Etappe 4/6 |
| 08 | KI-Assistent, Lernen | Quellen, keine Erfindungen, Präferenzprofil | ⏳ Etappe 4/5 |
| 09 | Echtzeit-Audio | Gespräche, Einladungen, sprachliche Freigabe | ⏳ Etappe 4 |
| 10 | Aktive Protokolle | verknüpfte, versionierte Einträge | ⏳ Etappe 3 |
| 11 | Herkunft & Freigaben | Herkunft je Änderung, Freigabe im Backend | 🟡 Herkunft ✅, Freigabe-Workflow ⏳ |
| 12 | Push | Erinnerungen, keine Inhalte auf Sperrbildschirm | ✅ Web-Push (neutraler Text), Ruhezeiten, Wiederholung, In-App-Liste; Termine/Gesprächseinladungen folgen mit Kalender bzw. Etappe 4 |
| 13 | Kalender, E-Mail | modulare Adapter | ⏳ Etappe 6 |
| 14 | Design | ruhig, hell/dunkel, große Touch-Flächen, WCAG 2.2 AA, Navigation Heute/Themen/Planung/Assistent/Mehr | ✅ Grundlage |
| 15 | EU & Datenschutz | alle persistenten Daten in EU | 🟡 Konzept, Hosting offen |
| 16 | Betrieb | Migrationen, Tests, Konflikte, Zeitzonen | 🟡 Monitoring/Deployment ⏳ |
| 16.1 | Backup & Restore | verschlüsselt, EU, getestet; lokaler Export | ⏳ vor Produktivbetrieb |
| 16.2 | Updates | Backup-Pflicht vor Release | ⏳ |
| 18 | Abnahme | E2E-Nachweise | 🟡 siehe STATUS.md |
