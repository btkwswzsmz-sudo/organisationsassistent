-- 002: Eigene Wiedervorlage je Aufgabe (ohne Abschluss, ohne Frist zu verändern)
--      und dokumentierte Stände/Versuche direkt an der Aufgabe.
ALTER TABLE tasks ADD COLUMN follow_up_at timestamptz;

ALTER TABLE notes ALTER COLUMN case_id DROP NOT NULL;
ALTER TABLE notes ADD COLUMN task_id uuid REFERENCES tasks(id) ON DELETE CASCADE;
ALTER TABLE notes ADD CONSTRAINT notes_target CHECK (case_id IS NOT NULL OR task_id IS NOT NULL);
CREATE INDEX notes_task_idx ON notes(task_id, created_at DESC);
CREATE INDEX tasks_follow_up_idx ON tasks(workspace_id, follow_up_at) WHERE follow_up_at IS NOT NULL;
