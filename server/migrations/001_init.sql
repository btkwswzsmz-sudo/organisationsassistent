-- 001_init: Fundament und Organisationskern
-- Alle Zeitpunkte als timestamptz (UTC gespeichert, Anzeige in lokaler Zeitzone).

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- array_to_string ist nicht als IMMUTABLE markiert; für generierte Suchspalten wird eine Hülle benötigt.
CREATE FUNCTION immutable_join(text[]) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT array_to_string($1, ' ') $$;

-- ---------- Benutzer und Sitzungen ----------
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE,
  display_name  text NOT NULL,
  password_hash text NOT NULL,
  time_zone     text NOT NULL DEFAULT 'Europe/Berlin',
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,           -- SHA-256 des Sitzungstokens, nie das Token selbst
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  user_agent  text
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

-- Konfigurierbare Standardintervalle für Wiedervorlagen (Tage), je Priorität
CREATE TABLE user_settings (
  user_id              uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  followup_days        jsonb NOT NULL DEFAULT '{"kritisch":2,"hoch":3,"normal":7,"niedrig":14}',
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- ---------- Arbeitsbereiche und Rechte ----------
CREATE TYPE workspace_kind AS ENUM ('privat', 'geschaeftlich', 'gemeinsam');
CREATE TYPE workspace_role AS ENUM ('reader', 'editor', 'admin', 'owner');

CREATE TABLE workspaces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  kind        workspace_kind NOT NULL,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

CREATE TABLE memberships (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         workspace_role NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships(user_id);

-- ---------- Vorgänge ----------
CREATE TYPE case_status AS ENUM ('aktiv', 'ruhend', 'abgeschlossen', 'archiviert');
CREATE TYPE priority AS ENUM ('niedrig', 'normal', 'hoch', 'kritisch');

CREATE TABLE cases (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title               text NOT NULL,
  description         text NOT NULL DEFAULT '',
  category            text NOT NULL DEFAULT '',
  tags                text[] NOT NULL DEFAULT '{}',
  status              case_status NOT NULL DEFAULT 'aktiv',
  priority            priority NOT NULL DEFAULT 'normal',
  responsible_user_id uuid REFERENCES users(id),
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  closed_at           timestamptz,
  version             integer NOT NULL DEFAULT 1,
  search              tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('german', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('german', coalesce(category, '') || ' ' || immutable_join(tags)), 'B') ||
    setweight(to_tsvector('german', coalesce(description, '')), 'C')
  ) STORED
);
CREATE INDEX cases_ws_idx ON cases(workspace_id, status);
CREATE INDEX cases_search_idx ON cases USING gin(search);

CREATE TABLE case_links (
  case_id        uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  linked_case_id uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (case_id, linked_case_id),
  CHECK (case_id <> linked_case_id)
);

-- ---------- Ansprechpartner ----------
CREATE TABLE contacts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL,
  organisation text NOT NULL DEFAULT '',
  role         text NOT NULL DEFAULT '',
  email        text NOT NULL DEFAULT '',
  phone        text NOT NULL DEFAULT '',
  notes        text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1,
  search       tsvector GENERATED ALWAYS AS (
    to_tsvector('german', name || ' ' || organisation || ' ' || role || ' ' || notes)
  ) STORED
);
CREATE INDEX contacts_ws_idx ON contacts(workspace_id);
CREATE INDEX contacts_search_idx ON contacts USING gin(search);

CREATE TABLE case_contacts (
  case_id    uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  role       text NOT NULL DEFAULT '',
  PRIMARY KEY (case_id, contact_id)
);

-- ---------- Aufgaben, Rückfragen, Erinnerungen, Fristen ----------
CREATE TYPE task_type AS ENUM ('aktion', 'rueckfrage', 'erinnerung');
CREATE TYPE task_status AS ENUM (
  'offen', 'in_bearbeitung', 'warten', 'teilweise', 'erledigt', 'verschoben', 'nicht_erforderlich'
);
CREATE TYPE deadline_kind AS ENUM ('rechtlich', 'vertraglich', 'sonstig');

CREATE TABLE tasks (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  case_id             uuid REFERENCES cases(id) ON DELETE SET NULL,
  contact_id          uuid REFERENCES contacts(id) ON DELETE SET NULL,
  title               text NOT NULL,
  description         text NOT NULL DEFAULT '',
  type                task_type NOT NULL DEFAULT 'aktion',
  status              task_status NOT NULL DEFAULT 'offen',
  priority            priority NOT NULL DEFAULT 'normal',
  due_at              timestamptz,               -- Fälligkeit bzw. Beginn des Zeitfensters
  window_end_at       timestamptz,               -- optionales Ende des Zeitfensters
  is_hard_deadline    boolean NOT NULL DEFAULT false, -- verbindliche Frist: nie automatisch verschieben
  deadline_kind       deadline_kind,
  assignee_user_id    uuid REFERENCES users(id),
  recurrence          jsonb,                     -- {"freq":"daily|weekly|monthly|yearly","interval":n}
  depends_on_task_id  uuid REFERENCES tasks(id) ON DELETE SET NULL,
  notify              jsonb NOT NULL DEFAULT '{"enabled":true}',
  result_note         text NOT NULL DEFAULT '',
  completed_at        timestamptz,
  postpone_count      integer NOT NULL DEFAULT 0,
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,
  search              tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('german', title), 'A') ||
    setweight(to_tsvector('german', description || ' ' || result_note), 'C')
  ) STORED,
  CHECK (NOT is_hard_deadline OR due_at IS NOT NULL),
  CHECK (window_end_at IS NULL OR due_at IS NULL OR window_end_at >= due_at)
);
CREATE INDEX tasks_ws_status_idx ON tasks(workspace_id, status, due_at);
CREATE INDEX tasks_case_idx ON tasks(case_id);
CREATE INDEX tasks_search_idx ON tasks USING gin(search);

-- ---------- Notizen / Gesprächsergebnisse ----------
CREATE TABLE notes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  case_id      uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind         text NOT NULL DEFAULT 'notiz',     -- notiz | gespraech
  body         text NOT NULL,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  search       tsvector GENERATED ALWAYS AS (to_tsvector('german', body)) STORED
);
CREATE INDEX notes_case_idx ON notes(case_id);
CREATE INDEX notes_search_idx ON notes USING gin(search);

-- ---------- Eingangskorb ----------
CREATE TYPE inbox_status AS ENUM ('neu', 'zugeordnet', 'verworfen');
CREATE TABLE inbox_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by   uuid NOT NULL REFERENCES users(id),
  body         text NOT NULL,
  status       inbox_status NOT NULL DEFAULT 'neu',
  case_id      uuid REFERENCES cases(id) ON DELETE SET NULL,
  task_id      uuid REFERENCES tasks(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX inbox_ws_idx ON inbox_items(workspace_id, status);

-- ---------- Änderungsverlauf (Herkunft, Freigaben) ----------
CREATE TYPE change_origin AS ENUM ('benutzer', 'ki', 'gemeinsam', 'system');

CREATE TABLE change_events (
  id                bigserial PRIMARY KEY,
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_type       text NOT NULL,      -- case | task | contact | note | inbox | workspace | membership
  entity_id         uuid NOT NULL,
  case_id           uuid,               -- für die Vorgangshistorie
  action            text NOT NULL,      -- create | update | status | postpone | complete | link | ...
  origin            change_origin NOT NULL DEFAULT 'benutzer',
  initiator_user_id uuid REFERENCES users(id),
  approver_user_id  uuid REFERENCES users(id),
  executor_user_id  uuid REFERENCES users(id),
  proposed_at       timestamptz,
  approved_at       timestamptz,
  executed_at       timestamptz NOT NULL DEFAULT now(),
  before            jsonb,
  after             jsonb,
  reason            text NOT NULL DEFAULT ''
);
CREATE INDEX change_events_case_idx ON change_events(case_id, executed_at DESC);
CREATE INDEX change_events_entity_idx ON change_events(entity_type, entity_id, executed_at DESC);

-- Historie ist nur anhängbar: UPDATE und DELETE werden verhindert.
-- (Löschung des ganzen Arbeitsbereichs per CASCADE bleibt möglich, z. B. für gesetzliche Löschpflichten.)
CREATE FUNCTION change_events_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'change_events ist unveränderlich';
  END IF;
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id) THEN
    RAISE EXCEPTION 'change_events darf nur mit dem Arbeitsbereich gelöscht werden';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER change_events_no_update BEFORE UPDATE OR DELETE ON change_events
  FOR EACH ROW EXECUTE FUNCTION change_events_immutable();
