-- 009: Umbau Etappe 4 – KI-Zusammenfassung je Aufgabe und Durchsprache mit der Assistentin
-- Zusammenfassungen werden gespeichert, damit erneutes Ansehen nichts kostet (neu nur bei Änderungen).
CREATE TABLE case_summaries (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id           uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  with_attachments  boolean NOT NULL,
  text              text NOT NULL,
  model             text NOT NULL,
  input_tokens      integer NOT NULL DEFAULT 0,
  output_tokens     integer NOT NULL DEFAULT 0,
  created_by        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX case_summaries_case_idx ON case_summaries(case_id, with_attachments, created_at DESC);

-- Neuer Vorschlagstyp: Wiedervorlage einer Aufgabe der Liste (mit Art und Notiz)
ALTER TABLE assistant_proposals DROP CONSTRAINT IF EXISTS assistant_proposals_kind_check;
ALTER TABLE assistant_proposals ADD CONSTRAINT assistant_proposals_kind_check
  CHECK (kind IN ('aufgabe_anlegen', 'wiedervorlage_setzen', 'notiz_hinzufuegen', 'vorgang_anlegen', 'wiedervorlage_aufgabe'));
