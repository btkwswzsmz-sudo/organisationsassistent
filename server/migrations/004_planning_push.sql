-- Etappe 3: 14-Tage-Planung mit Protokoll, Benachrichtigungen (In-App + Web-Push), Ruhezeiten

ALTER TABLE user_settings
  ADD COLUMN planning_weekday  smallint NOT NULL DEFAULT 1 CHECK (planning_weekday BETWEEN 0 AND 6), -- 0 = Sonntag
  ADD COLUMN planning_time     text NOT NULL DEFAULT '08:00' CHECK (planning_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  ADD COLUMN daily_capacity    smallint NOT NULL DEFAULT 6 CHECK (daily_capacity BETWEEN 1 AND 50),
  ADD COLUMN quiet_start       text NOT NULL DEFAULT '21:00' CHECK (quiet_start ~ '^[0-2][0-9]:[0-5][0-9]$'),
  ADD COLUMN quiet_end         text NOT NULL DEFAULT '07:00' CHECK (quiet_end ~ '^[0-2][0-9]:[0-5][0-9]$'),
  ADD COLUMN reminder_repeat_hours smallint NOT NULL DEFAULT 4 CHECK (reminder_repeat_hours BETWEEN 1 AND 72),
  ADD COLUMN reminder_max_repeats  smallint NOT NULL DEFAULT 2 CHECK (reminder_max_repeats BETWEEN 0 AND 10),
  ADD COLUMN push_enabled      boolean NOT NULL DEFAULT true;

CREATE TYPE planning_status AS ENUM ('offen', 'abgeschlossen', 'abgebrochen');
CREATE TYPE planning_item_status AS ENUM (
  'vorgeschlagen', 'bestaetigt', 'abgelehnt', 'zurueckgestellt', 'ausgefuehrt', 'fehlgeschlagen', 'notiert');

-- Eine Planungssitzung gehört einer Person; sie umfasst ihre Arbeitsbereiche (oder einen ausgewählten).
CREATE TABLE planning_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id  uuid REFERENCES workspaces(id) ON DELETE CASCADE, -- NULL = alle eigenen Bereiche
  channel       text NOT NULL DEFAULT 'oberflaeche',              -- oberflaeche | text | audio
  range_start   timestamptz NOT NULL,
  range_end     timestamptz NOT NULL,
  status        planning_status NOT NULL DEFAULT 'offen',
  baseline      jsonb NOT NULL,          -- ursprünglicher Plan zum Start (unveränderlich)
  summary       text NOT NULL DEFAULT '',
  notes         text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       integer NOT NULL DEFAULT 1
);
CREATE INDEX planning_sessions_user_idx ON planning_sessions(user_id, created_at DESC);

-- Einzelne Punkte der Sitzung: Vorschläge (regelbasiert) und eigene Einträge (Entscheidung, offene Frage, nächster Schritt)
CREATE TABLE planning_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      uuid NOT NULL REFERENCES planning_sessions(id) ON DELETE CASCADE,
  workspace_id    uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  position        integer NOT NULL DEFAULT 0,
  kind            text NOT NULL,   -- verschieben | neu_planen | wiedervorlage | zwischenreminder | hinweis | entscheidung | offen | naechster_schritt
  origin          change_origin NOT NULL DEFAULT 'system',
  task_id         uuid REFERENCES tasks(id) ON DELETE SET NULL,
  case_id         uuid REFERENCES cases(id) ON DELETE SET NULL,
  title           text NOT NULL,
  reason          text NOT NULL DEFAULT '',
  previous        jsonb,           -- Stand der Aufgabe beim Vorschlag (inkl. version)
  proposed        jsonb,           -- vorgeschlagene Änderung bzw. neue Aufgabe
  needs_review    boolean NOT NULL DEFAULT false, -- unklar, bitte prüfen
  status          planning_item_status NOT NULL DEFAULT 'vorgeschlagen',
  result          text NOT NULL DEFAULT '',
  created_task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  decided_at      timestamptz,
  executed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX planning_items_session_idx ON planning_items(session_id, position);

-- Benachrichtigungen: zugleich In-App-Liste und Grundlage für Push. dedupe_key verhindert Doppelte.
CREATE TABLE notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id  uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  kind          text NOT NULL,       -- faellig | nachfrage | frist | planung
  task_id       uuid REFERENCES tasks(id) ON DELETE CASCADE,
  title         text NOT NULL,       -- nur in der App sichtbar
  url           text NOT NULL DEFAULT '/',
  dedupe_key    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_sent_at  timestamptz,
  send_count    integer NOT NULL DEFAULT 0,
  next_send_at  timestamptz,         -- nächste (Wiederholungs-)Zustellung; NULL = keine weitere
  read_at       timestamptz,
  resolved_at   timestamptz,         -- Anlass erledigt (Aufgabe aktualisiert/erledigt) – Wegwischen allein zählt nicht
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX notifications_open_idx ON notifications(user_id, resolved_at, created_at DESC);
CREATE INDEX notifications_send_idx ON notifications(next_send_at) WHERE resolved_at IS NULL;

CREATE TABLE push_subscriptions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    text NOT NULL UNIQUE,
  p256dh      text NOT NULL,
  auth        text NOT NULL,
  device_name text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_ok_at  timestamptz,
  fail_count  integer NOT NULL DEFAULT 0
);

-- Serverweite Schlüssel (z. B. VAPID für Web-Push), einmalig erzeugt
CREATE TABLE server_keys (
  name       text PRIMARY KEY,
  value      jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
