-- Etappe 4: KI-Assistentin. Die KI liest nur und macht Vorschläge; geändert wird erst nach Freigabe.
CREATE TABLE assistant_conversations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       text NOT NULL DEFAULT 'Gespräch',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON assistant_conversations (user_id, updated_at DESC);

CREATE TABLE assistant_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user', 'assistant')),
  -- vollständige API-Inhaltsblöcke (Text, Werkzeugaufrufe, Werkzeugergebnisse) für den Gesprächsverlauf
  content         jsonb NOT NULL,
  -- sichtbarer Text für die Anzeige ('' bei reinen Werkzeug-Nachrichten)
  display_text    text NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON assistant_messages (conversation_id, created_at);

CREATE TABLE assistant_proposals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('aufgabe_anlegen', 'wiedervorlage_setzen', 'notiz_hinzufuegen', 'vorgang_anlegen')),
  payload         jsonb NOT NULL,
  summary         text NOT NULL,
  reason          text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'ausgefuehrt', 'abgelehnt', 'fehlgeschlagen')),
  result          jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz
);
CREATE INDEX ON assistant_proposals (conversation_id);

-- Verbrauch je Tag für die Kostengrenze
CREATE TABLE ai_usage (
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day           date NOT NULL,
  input_tokens  bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  requests      int NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

ALTER TABLE user_settings ADD COLUMN assistant_speak boolean NOT NULL DEFAULT true;
