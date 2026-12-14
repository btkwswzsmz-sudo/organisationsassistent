# Hinweise für Entwicklungssitzungen

- Sprache der Oberfläche und Dokumentation: Deutsch. Auftraggeber ist kein Programmierer.
- Verbindliche Vorgaben stehen im Master-Prompt 4.1 (REQUIREMENTS.md fasst zusammen).
- Vor Änderungen STATUS.md lesen; nach Änderungen STATUS.md und CHANGELOG.md aktualisieren.
- Tests: `npm test` (benötigt PostgreSQL mit Datenbank `orga_test`, siehe docker-compose.yml).
- Jede schreibende Route: Rolle prüfen (`requireRole`/`loadScoped`), Bezüge auf denselben Arbeitsbereich
  prüfen, versioniert aktualisieren (`versionedUpdate`), `recordChange` aufrufen.
- Verbindliche Fristen nie automatisch ändern. KI darf nie ohne gespeicherte Freigabe produktiv ändern.
- Nur synthetische Testdaten. Keine kostenpflichtigen Buchungen oder Veröffentlichungen ohne Zustimmung.
- Schemaänderungen nur als neue Datei in `server/migrations/` (nie bestehende Migrationen ändern).
