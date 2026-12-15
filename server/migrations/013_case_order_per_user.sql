-- 013: Reihenfolge der Aufgabenliste je Person (Prüfung 15.12.2026)
--  * Bisher galt eine gemeinsame Reihenfolge (cases.sort_key) für alle Mitglieder, und beim Neu-Nummerieren wurden
--    auch Aufgaben in Bereichen geändert, in denen die Person nur Leserechte hat.
--  * Jetzt hat jede Person ihre eigene Reihenfolge. Aufgaben ohne Position (neu angelegt, auch von der Assistentin,
--    aus dem Eingangskorb oder aus einer E-Mail) stehen oben, die neueste zuerst.
--  * Die bisherige Reihenfolge wird für alle Mitglieder übernommen. cases.sort_key bleibt unverändert erhalten.
CREATE TABLE case_order (
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  case_id  uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  sort_key double precision NOT NULL,
  PRIMARY KEY (user_id, case_id)
);
CREATE INDEX case_order_case_idx ON case_order(case_id);

INSERT INTO case_order (user_id, case_id, sort_key)
  SELECT m.user_id, c.id, c.sort_key
  FROM cases c JOIN memberships m ON m.workspace_id = c.workspace_id
  WHERE c.sort_key IS NOT NULL
ON CONFLICT DO NOTHING;
