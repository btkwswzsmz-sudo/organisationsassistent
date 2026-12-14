# Sicherheit

Keine absolute Sicherheitsgarantie. Stand: Etappe 1, noch nicht extern geprüft.

## Umgesetzt
- Passwörter mit Argon2id; Sitzungstoken zufällig (256 Bit), in der DB nur als SHA-256
- Cookies `HttpOnly`, `SameSite=Lax`, in Produktion `Secure`
- Schreibende Anfragen aus fremdem Origin werden abgelehnt (CSRF-Schutz); JSON-only API
- Rate-Limit für Anmeldung/Registrierung; gleich lange Antwortzeit bei unbekannter E-Mail
- Serverseitige Rechteprüfung in jeder Route, inkl. Suche, Listen und Bezügen zwischen Datensätzen;
  Nichtmitglieder erhalten 404
- Eingabevalidierung mit zod; parametrisierte SQL-Abfragen (keine String-Verkettung)
- Unveränderliche Historie (Datenbank-Trigger); Löschung nur zusammen mit dem Arbeitsbereich
- Logging ohne Cookies/Authorization-Header; keine Geheimnisse im Code (`.env`, nicht eingecheckt)

## Bedrohungsmodell (Kurzfassung)
| Bedrohung | Maßnahme jetzt | Geplant |
|---|---|---|
| Externe Angriffe (Web/API) | Validierung, Rechte, CSRF-Schutz, Rate-Limit | Security-Header, WAF/Proxy, Abhängigkeitsprüfung in CI |
| Passwort-Raten / Kontoübernahme | Argon2id, Rate-Limit | Passkeys, MFA für Admins, sichere Kontowiederherstellung |
| Kompromittiertes Konto im gemeinsamen Bereich | Rollen, Historie | Benachrichtigungen bei Rechteänderungen, Sitzungsverwaltung |
| Fehlbedienung | Konfliktprüfung, Fristschutz, Historie | Rückgängig mit Konfliktprüfung |
| Missbräuchlicher Admin-Zugriff | private Bereiche nicht teilbar | getrennte Dienstkonten, Audit des Betriebs, Verschlüsselung |
| Prompt-Injection über Dokumente (KI) | – | Dokumente als Daten, KI-Werkzeuge mit Benutzerrechten, Freigabe im Backend |

## Meldung von Schwachstellen
Bitte direkt an den Projektinhaber, nicht öffentlich.

## Push-Benachrichtigungen (ab 0.5.0)
- Inhalt jeder Push-Nachricht ist ein neutraler Satz (z. B. „Eine Erinnerung ist fällig.“) und ein App-Link;
  Titel und Details sieht man nur in der App. Die Nachricht ist Ende-zu-Ende verschlüsselt (Web-Push, VAPID).
- Abonnements werden nur für bekannte Push-Dienste angenommen (Apple, Google, Mozilla, Microsoft), damit der Server
  keine beliebigen Adressen aufruft. Abgelaufene Abos werden automatisch entfernt.
- VAPID-Schlüssel werden beim ersten Start erzeugt und in der Datenbank gespeichert (`server_keys`, im Backup enthalten).

## Härtung aus dem Testbericht (ab 0.6.0)
- Passwortregeln: mindestens 10 Zeichen, genug verschiedene Zeichen, nicht E-Mail/Name, keine bekannten Muster.
- Passwort ändern (meldet alle anderen Sitzungen ab) und „Andere Geräte abmelden“.
- Neuer Passkey nur mit Anmeldung jünger als 15 Minuten oder erneuter Passworteingabe (Schutz bei gestohlener Sitzung).
- Content-Security-Policy, `nosniff`, `Referrer-Policy`; Upload-Gesamtgröße pro Anfrage begrenzt (Speicherschutz).
- Server-Protokoll ohne Abfrageparameter (keine Suchbegriffe im Log).
- DSGVO: Export aller eigenen Daten, Löschen von Konto, Vorgang, Aufgabe, Ansprechpartner und Eingangskorb-Eintrag.
  Die Historie bleibt unveränderlich; nur beim Löschen werden Inhalte (vorher/nachher/Grund) über einen eng
  begrenzten, protokollierten Schalter geschwärzt. In Backups bleibt Gelöschtes bis zum Ablauf (max. 12 Monate).
- Datensicherung meldet Erfolg/Fehlschlag an die App; bei Fehlschlag oder > 36 h ohne Erfolg neutrale Warnung.
- Offen: Backups sind vom Server aus löschbar (restic über SFTP). Empfehlung: Snapshots der Storage Box im
  Hetzner-Konto aktivieren, damit eine geschützte Kopie besteht. Dateiablage auf dem Server noch unverschlüsselt.
