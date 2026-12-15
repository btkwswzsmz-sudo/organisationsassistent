# Changelog

## 0.13.1 – 15.12.2026 (Korrekturen aus der Code-Prüfung)
- Anzeige: Bei Fristen stand „Verbindliche verbindliche Frist“; jetzt „Verbindliche Frist“ bzw. „Rechtliche Frist“ /
  „Vertragliche Frist“ (Hinweis Norman)
- E-Mail-Abruf: eine fehlerhafte oder zu große Mail blockiert den Abruf nicht mehr; sie erscheint als Hinweis im
  E-Mail-Eingang. Null-Zeichen in Mails werden entfernt
- E-Mail: zwei gleichzeitige Klicks ordnen eine Mail nie doppelt zu; der Mailtext liegt nach dem Zuordnen nur noch im
  Eintrag (Löschen des Eintrags löscht ihn wirklich); offene Löschaufträge gelten nur für das bisherige Postfach;
  Mailserver im eigenen Netz sind gesperrt, Fehlermeldungen ohne technische Details
- Kalender-Abo: der geheime Schlüssel im Link steht nicht mehr im Server-Protokoll; Semikolons in Titeln werden
  korrekt maskiert
- Aufgabenliste: Reihenfolge gehört jeder Person selbst (Migration 013). Neue Aufgaben, auch von der Assistentin,
  aus dem Eingangskorb oder aus einer E-Mail, stehen oben; Ziehen landet immer an der gewählten Stelle
- Erinnerungen: Teilaufgaben mit eigenem Termin innerhalb einer Aufgabe erinnern wieder per Push (nicht doppelt zur
  Wiedervorlage); Links in Fristerinnerungen öffnen die Aufgabe
- Gemeinsame Bereiche: Anhänge noch nicht zugeordneter E-Mails sieht nur die Person, deren Postfach es ist
  (auch nicht im Datenexport anderer); Verschieben eines Anhangs in eine andere Aufgabe löst ihn vom alten Eintrag
- Neuer Eintrag: scheitert nur der Anhang, lädt „Speichern“ nur den Anhang erneut, statt den Eintrag doppelt anzulegen
- Gesprächsmodus: wird die Verbindung getrennt, bricht die KI-Anfrage sofort ab (keine unnötigen Kosten)

## 0.13.0 – 15.12.2026 (Assistentin: freihändiger Gesprächsmodus)
- Knopf „Gespräch (freihändig)“: die App erkennt selbst, wann du anfängst und aufhörst zu sprechen (Lautstärke,
  läuft nur auf dem Gerät), schickt den Satz ab, liest die Antwort vor und hört danach wieder zu
- Beenden per Knopf oder gesprochen („Danke, das war's“, „Ende“, „Stopp“); Tippen während des Vorlesens unterbricht;
  nach längerer Stille pausiert das Gespräch, das Mikrofon ist nur beim Zuhören an
- Antworten kommen Stück für Stück (auch beim Schreiben) und werden Satz für Satz vorgelesen, sobald der erste
  Satz fertig ist, statt auf die ganze Antwort zu warten
- Im Gesprächsmodus antwortet die Assistentin kurz und ohne Listen; eigenes, schnelleres Modell einstellbar
  (`AI_MODEL_CHAT`)
- Caddy: Live-Antworten werden nicht gepuffert oder komprimiert (deploy/Caddyfile)

## 0.12.1 – 15.12.2026
- „Löschen“ im E-Mail-Eingang entfernt die Mail auch auf dem Mailserver endgültig, einschließlich Papierkorb
  („Gelöschte Objekte“), Wunsch Norman; Abgleich über UID und Message-ID, damit keine andere Mail getroffen wird;
  klappt es nicht sofort, versucht es der Hintergrunddienst erneut (Migration 012)

## 0.12.0 – 15.12.2026 (Umbau, Etappe 5 Teil 2: E-Mail-Eingang)
- Eigenes Ablage-Postfach (z. B. ablage@eigene-domain.de) unter „Mehr → E-Mail-Postfach“ einrichten; die Verbindung
  wird beim Speichern geprüft, das Passwort verschlüsselt gespeichert (AES-256-GCM, Schlüssel nur in `deploy/.env`)
  und nie wieder angezeigt; Vorlagen für gängige Anbieter
- Abruf alle 5 Minuten oder auf Knopfdruck; nur lesen, als gelesen markieren, im Postfach wird nichts gelöscht
- Neue Seite „E-Mail-Eingang“: je Mail „Zu Aufgabe hinzufügen“ (passende Aufgaben oben, mit Suche), „Als neue
  Aufgabe“ oder „Verwerfen“; nichts wird automatisch zugeordnet
- Zugeordnete Mail wird ein datierter Dokumentationseintrag (Absender, Betreff, Text) mit ihren Anhängen und der
  Originalmail (.eml) fest am Eintrag; Anhänge werden wie Uploads geprüft (Typ, Virenscan), unzulässige nicht übernommen
- Hinweis „neue E-Mails“ über der Aufgabenliste; Datenexport und Kontolöschung berücksichtigen E-Mails
- Manuelles Anhängen von Dateien je Eintrag („Anhang“ im neuen Eintrag) bleibt unverändert

## 0.11.0 – 15.12.2026 (Umbau, Etappe 5 Teil 1: Kalender-Abo)
- Wiedervorlagen und verbindliche Fristen als abonnierbarer Kalender (iPhone, Mac, Outlook, Google), stündlich
  aktualisiert; Fristen mit Erinnerung 3 Tage und 1 Tag vorher; Tipp auf den Termin öffnet die Aufgabe
- Standard: neutrale Titel („Rückfrage“, „Frist“), damit Kalenderdienste keine Inhalte sehen; Titel nur auf Wunsch
- Geheimer Link (nur als Hash gespeichert), jederzeit erneuerbar oder abschaltbar unter „Mehr“

## 0.10.0 – 15.12.2026 (Umbau, Etappe 4: Zusammenfassung und Durchsprache)
- KI-Zusammenfassung je Aufgabe auf Knopfdruck, wahlweise mit dem Text der Anhänge; wird gespeichert und nur bei
  Änderungen neu erstellt (kostet beim erneuten Ansehen nichts), Vorlesen mit Gerätestimme; ändert keine Daten
- Durchsprache mit der Assistentin für die nächsten 3, 7, 10 oder 14 Tage: Themen ankreuzen, sie geht sie
  nacheinander durch, Antworten per Sprache; Einträge und Wiedervorlagen (mit Art) nur als Vorschlag mit Freigabe
- Assistentin kennt die neue Aufgabenliste (Wiedervorlage mit Art, Dokumentation); eigenes Modell für
  Zusammenfassungen einstellbar (`AI_MODEL_SUMMARY`), Tagesgrenze gilt für alles

## 0.9.0 – 15.12.2026 (Umbau, Etappe 3: Überblick und Farbwelten; schnellere Spracherkennung)
- Neue Seite „Überblick“: offene Aufgaben, fällige Wiedervorlagen, heute dran, ohne Wiedervorlage, Fristen in
  14 Tagen, erledigt diese Woche und Vorwoche, Verlauf über 8 Wochen (auch als Tabelle), lange Unberührtes
- Einstellbare Grenze für offene Aufgaben mit Hinweis; motivierende Zeile über der Aufgabenliste
- 7 Farbwelten (Klar, Morgenrot, Sonne, Wald, Ozean, Lavendel, Nacht) mit farbigem Hintergrund (abschaltbar);
  die Wahl gilt auf allen Geräten
- Spracherkennung kostenlos beschleunigt: whisper.cpp mit AVX2/FMA gebaut (vorher nur SSE), Modell bleibt
  geladen und wird schon beim Start der Aufnahme vorgeladen, schnelle Dekodierung; Rückfall auf whisper-cli;
  Messskript `deploy/bench-speech.sh`

## 0.8.0 – 15.12.2026 (Umbau, Etappe 1 und 2: To-do-Liste)
- Neue Startseite „To-dos“: nur Überschriften untereinander, Reihenfolge per Ziehen am Griff (auch auf dem iPhone)
  oder mit den Pfeiltasten; neues To-do direkt oben eintippen oder über „+“ (mit Sprache und Wiedervorlage)
- Wiedervorlage je To-do mit Datum/Uhrzeit, Art (Rückfrage, E-Mail, Abarbeiten, eigene Notiz) und Notiz;
  Push-Erinnerung zum Zeitpunkt (neutraler Text), endet beim Verschieben oder Erledigen
- Detailseite: Dokumentation als Verlauf mit Datum und Uhrzeit, Anhänge fest dem Eintrag zugeordnet,
  „Alle Anhänge“ als Sammelansicht, „Erledigt – ins Archiv“ (rückgängig machbar), Löschen mit Bestätigung
- Neue Seite „Archiv“; Navigation: Aufgaben, Archiv, +, Assistentin, Mehr
- Benennung (Wunsch Norman): In der Oberfläche heißen To-dos „Aufgaben“; die bisherigen Aufgaben innerhalb
  einer Aufgabe heißen „Teilaufgaben“ (erweiterte Ansicht)
- Bestehende Daten: offene Aufgaben ohne Vorgang werden eigene To-dos; nächste Fälligkeit wird Wiedervorlage;
  verbindliche Fristen bleiben unverändert und erscheinen als Hinweis im To-do
- Erinnerungen für Aufgaben innerhalb eines To-dos laufen jetzt über die Wiedervorlage des To-dos (keine Doppelten)

## 0.7.0 – 14.12.2026 (Etappe 4, Teil 1: Assistentin)
- Seite „Assistentin“: schreiben oder sprechen, Antworten mit weiblicher Stimme des Geräts vorlesen (Stimme wählbar)
- Sie liest Vorgänge, Aufgaben, Fristen und die Tagesübersicht mit deinen Rechten und schlägt Aufgaben,
  Wiedervorlagen, Notizen und Vorgänge vor – geändert wird erst nach „Übernehmen“ (Historie: Herkunft KI)
- Anbieter: Claude über Amazon Bedrock in Frankfurt (EU); ohne Einrichtung bleibt die Assistentin aus
- Kostenschutz: Tagesgrenze je Person; Gespräche im Datenexport, beim Konto-Löschen mit gelöscht
- Erinnerungen zu Aufgaben ohne Vorgang führen jetzt direkt zur Aufgabe

## 0.6.0 – 14.12.2026 (Korrekturen aus dem unabhängigen Test, alle 25 Punkte)
Datenrisiken
- Wiederkehrende Aufgaben: erneutes Erledigen erzeugt keine doppelte Folgeaufgabe/Frist mehr; Monatsende (31.) und
  Uhrzeit über die Sommerzeit bleiben dauerhaft erhalten (Berechnung ab Serienstart)
- Verbindliche Frist auf „nicht erforderlich“ nur mit Bestätigung und Grund; Aufheben einer Frist eigens in der Historie
- Wiedervorlage-Vorschlag bei naher Frist liegt immer vor der Frist, Begründung korrigiert
- Abgelaufene Anmeldung: Dialog zum Neu-Anmelden, Eingaben bleiben erhalten; ohne Internet deutsche Meldung,
  Anzeige mit Hinweis statt Anmeldemaske
- Schnellerfassung behält Text als Entwurf bis zum erfolgreichen Speichern; Dialoge bleiben bei Fehlern offen
- Eingangskorb: „Verwerfen“ mit „Rückgängig“, Liste „Verworfene“ mit Wiederherstellen und endgültigem Löschen
Alltag
- iPhone: „+“ mittig in der unteren Leiste statt schwebendem Knopf; Eingangskorb und Suche oben mit einem Tipp
- „Choose Files“ ausgeblendet; Mehrzahl-Texte; Versionsanzeige; Begriff durchgehend „Vorgang“
- Suche: live beim Tippen, findet Eingangskorb, zeigt Erledigtes, Aufgaben haben eigene Seite (/aufgaben/…)
- Historie beim Entfernen von Mitgliedern (Zuständigkeit) vollständig
- Datum-Schnellwahl bei neuen Aufgaben; Hinweis bei Aufgaben ohne Datum; neuer Vorgang direkt aus dem Eingangskorb;
  Schnellerfassung im Vorgang als Notiz zu diesem Vorgang; ⌘/Strg+Enter
- Gesetzliche Feiertage je Bundesland (Einstellung) bei Wiedervorlagen und Planung
- Kurze Einführung für neue Konten; klarerer Passkey-Text; Installationshinweis; Telefonnummern antippbar
Datenschutz und Sicherheit
- „Meine Daten“: vollständiger Export (JSON), Konto löschen; Vorgänge, Aufgaben, Ansprechpartner und
  Eingangskorb-Einträge endgültig löschbar, Inhalte werden in der Historie geschwärzt
- Passwortregeln (keine trivialen Passwörter), Passwort ändern, andere Geräte abmelden, Passkey hinzufügen nur mit
  frischer Anmeldung oder Passwort
- Content-Security-Policy; Upload-Gesamtgröße begrenzt; Suchbegriffe nicht mehr im Server-Protokoll
- Warnung (In-App/Push, neutral) wenn die nächtliche Datensicherung fehlschlägt oder ausbleibt; Anzeige unter „Mehr“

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
