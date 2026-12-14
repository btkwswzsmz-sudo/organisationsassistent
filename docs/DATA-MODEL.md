# Datenmodell (Migration `server/migrations/001_init.sql`)

| Tabelle | Zweck | Wichtige Felder |
|---|---|---|
| `users` | Benutzer | E-Mail, Anzeigename, Argon2id-Passworthash, Zeitzone |
| `sessions` | Anmeldesitzungen | nur SHA-256 des Tokens, Ablaufdatum |
| `user_settings` | Einstellungen | Standard-Wiedervorlageintervalle je Priorität |
| `workspaces` | Arbeitsbereiche | Art: privat / geschäftlich / gemeinsam |
| `memberships` | Rechte | Rolle: owner / admin / editor / reader |
| `cases` | **Vorgänge** | Titel, Beschreibung, Kategorie, Schlagwörter, Status (aktiv/ruhend/abgeschlossen/archiviert), Priorität, Verantwortlich, Version, Volltextindex |
| `case_links` | Verknüpfte Vorgänge | nur innerhalb eines Arbeitsbereichs |
| `contacts`, `case_contacts` | Ansprechpartner, Zuordnung mit Rolle | |
| `tasks` | Aufgaben, Rückfragen, Erinnerungen, Fristen | Typ, 7 Status, Fälligkeit + Zeitfenster, `is_hard_deadline` + Art, Zuständig, Wiederholung, Abhängigkeit, Benachrichtigung, Ergebnis, Verschiebungszähler, eigene Wiedervorlage `follow_up_at` (unabhängig von Frist), Version |
| `notes` | Notizen und Gesprächsergebnisse | Art notiz/gespraech; Bezug auf Vorgang und/oder Aufgabe (`task_id`) |
| `inbox_items` | Eingangskorb | Status neu/zugeordnet/verworfen |
| `change_events` | Unveränderliche Historie | Herkunft, Initiator, Freigebender, Ausführender, Vorschlags-/Freigabe-/Ausführungszeit, vorher/nachher, Grund |

| `documents` | Dokumente | Anzeigename, Kategorie, MIME-Typ (am Inhalt erkannt), Größe, SHA-256, zufälliger Speicherschlüssel, Virenprüfstatus, extrahierter Text |
| `passkeys`, `webauthn_challenges` | Touch ID / Face ID | nur öffentlicher Schlüssel, Zähler; Einmal-Challenges mit Ablauf |

Geplante Erweiterungen: `suggestions`/`approvals` (Etappe 4, gebunden an Datensatzversion),
`planning_sessions`/`protocol_entries` (Etappe 3), `preferences` (Etappe 5), `calendar_accounts` (Etappe 6).
