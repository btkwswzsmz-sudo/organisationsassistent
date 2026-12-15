-- 007: Umbau auf To-do-Liste (Etappe 1 und 2 des Umbaus)
--  * Jeder Vorgang ist ein To-do: eigene Reihenfolge (sort_key), Wiedervorlage mit Art und Notiz.
--  * Anhänge können fest einem Dokumentationseintrag (Notiz) zugeordnet werden.
--  * Benachrichtigungen können sich direkt auf ein To-do beziehen.
--  * Offene Aufgaben ohne Vorgang werden zu eigenen To-dos; bisherige Daten bleiben erhalten.

ALTER TABLE cases ADD COLUMN sort_key double precision;
ALTER TABLE cases ADD COLUMN follow_up_at timestamptz;
ALTER TABLE cases ADD COLUMN follow_up_kind text
  CHECK (follow_up_kind IN ('rueckfrage', 'email', 'abarbeiten', 'frei'));
ALTER TABLE cases ADD COLUMN follow_up_note text NOT NULL DEFAULT '';
CREATE INDEX cases_follow_up_idx ON cases(follow_up_at) WHERE follow_up_at IS NOT NULL;
CREATE INDEX cases_sort_idx ON cases(workspace_id, sort_key);

ALTER TABLE documents ADD COLUMN note_id uuid REFERENCES notes(id) ON DELETE SET NULL;
CREATE INDEX documents_note_idx ON documents(note_id) WHERE note_id IS NOT NULL;

ALTER TABLE notifications ADD COLUMN case_id uuid REFERENCES cases(id) ON DELETE CASCADE;

-- Offene Aufgaben ohne Vorgang → eigenes To-do
CREATE TEMP TABLE task_to_case ON COMMIT DROP AS
  SELECT t.id AS task_id, gen_random_uuid() AS case_id, t.workspace_id, t.title, t.created_by, t.priority
  FROM tasks t
  WHERE t.case_id IS NULL AND t.status NOT IN ('erledigt', 'nicht_erforderlich');

INSERT INTO cases (id, workspace_id, title, priority, responsible_user_id, created_by)
  SELECT case_id, workspace_id, title, priority, created_by, created_by FROM task_to_case;
UPDATE tasks t SET case_id = m.case_id FROM task_to_case m WHERE t.id = m.task_id;
UPDATE notes n SET case_id = m.case_id FROM task_to_case m WHERE n.task_id = m.task_id AND n.case_id IS NULL;
UPDATE documents d SET case_id = m.case_id FROM task_to_case m WHERE d.task_id = m.task_id AND d.case_id IS NULL;

INSERT INTO change_events (workspace_id, entity_type, entity_id, case_id, action, origin, after, reason)
  SELECT workspace_id, 'case', case_id, case_id, 'create', 'system',
         jsonb_build_object('title', title, 'ausAufgabe', task_id), 'Umstellung auf To-do-Liste'
  FROM task_to_case;

-- Wiedervorlage aus der nächsten offenen Aufgabe übernehmen (Fristen selbst bleiben unverändert an der Aufgabe)
UPDATE cases c SET follow_up_at = x.at, follow_up_kind = 'abarbeiten',
  follow_up_note = CASE WHEN x.title = c.title THEN '' ELSE x.title END
FROM (
  SELECT DISTINCT ON (t.case_id) t.case_id, coalesce(t.follow_up_at, t.due_at) AS at, t.title
  FROM tasks t
  WHERE t.case_id IS NOT NULL AND t.status NOT IN ('erledigt', 'nicht_erforderlich')
    AND coalesce(t.follow_up_at, t.due_at) IS NOT NULL
  ORDER BY t.case_id, coalesce(t.follow_up_at, t.due_at)
) x
WHERE c.id = x.case_id AND c.status IN ('aktiv', 'ruhend');

-- Anfangsreihenfolge: nach Wiedervorlage, dann nach Anlage
UPDATE cases c SET sort_key = r.n * 1024
FROM (
  SELECT id, row_number() OVER (ORDER BY follow_up_at NULLS LAST, created_at) AS n
  FROM cases
) r
WHERE c.id = r.id;
