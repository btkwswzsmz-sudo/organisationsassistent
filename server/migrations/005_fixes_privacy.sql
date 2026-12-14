-- Korrekturen aus dem Test vom 14.12.2026 und Datenschutzfunktionen

-- Wiederholungen: feste Serie (Startzeitpunkt + laufende Nummer), damit Monatsende und Sommerzeit nicht verrutschen,
-- und Verweis auf die bereits erzeugte Folgeaufgabe (keine Doppelten beim erneuten Erledigen).
ALTER TABLE tasks
  ADD COLUMN series_start_at    timestamptz,
  ADD COLUMN series_index       integer NOT NULL DEFAULT 0,
  ADD COLUMN recurrence_next_id uuid REFERENCES tasks(id) ON DELETE SET NULL;
UPDATE tasks SET series_start_at = due_at WHERE recurrence IS NOT NULL AND due_at IS NOT NULL;

-- Feiertage (Bundesland) und Einführung
ALTER TABLE user_settings
  ADD COLUMN holiday_region text NOT NULL DEFAULT 'DE',
  ADD COLUMN onboarding_done boolean NOT NULL DEFAULT false;

-- Historie: bleibt unveränderlich. Einzige Ausnahme ist das Schwärzen personenbezogener Inhalte bei einer
-- Löschung nach DSGVO; dafür muss die Sitzung ausdrücklich orga.redaction = 'on' setzen, und nur
-- before/after/reason dürfen sich ändern.
CREATE OR REPLACE FUNCTION change_events_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF coalesce(current_setting('orga.redaction', true), '') = 'on'
       AND NEW.id = OLD.id AND NEW.workspace_id = OLD.workspace_id AND NEW.entity_type = OLD.entity_type
       AND NEW.entity_id = OLD.entity_id AND NEW.action = OLD.action AND NEW.origin = OLD.origin
       AND NEW.executed_at = OLD.executed_at THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'change_events ist unveränderlich';
  END IF;
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id) THEN
    RAISE EXCEPTION 'change_events darf nur mit dem Arbeitsbereich gelöscht werden';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

ALTER TABLE users ADD COLUMN deleted_at timestamptz;
