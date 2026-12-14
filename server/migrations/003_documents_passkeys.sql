-- 003: Dokumente und Passkeys (Face ID / Touch ID)

CREATE TYPE scan_status AS ENUM ('sauber', 'nicht_geprueft', 'infiziert');

CREATE TABLE documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  case_id        uuid REFERENCES cases(id) ON DELETE SET NULL,
  task_id        uuid REFERENCES tasks(id) ON DELETE SET NULL,
  name           text NOT NULL,             -- Anzeigename (umbenennbar)
  original_name  text NOT NULL,
  category       text NOT NULL DEFAULT '',
  mime_type      text NOT NULL,
  size_bytes     bigint NOT NULL,
  sha256         text NOT NULL,
  storage_key    text NOT NULL UNIQUE,      -- zufälliger Dateiname im Speicher, nie vom Benutzer bestimmt
  scan_status    scan_status NOT NULL DEFAULT 'nicht_geprueft',
  extracted_text text NOT NULL DEFAULT '',  -- für die Volltextsuche (PDF, Word, Text)
  uploaded_by    uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        integer NOT NULL DEFAULT 1,
  search         tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('german', name || ' ' || category), 'A') ||
    setweight(to_tsvector('german', left(extracted_text, 500000)), 'C')
  ) STORED
);
CREATE INDEX documents_ws_idx ON documents(workspace_id, created_at DESC);
CREATE INDEX documents_case_idx ON documents(case_id);
CREATE INDEX documents_search_idx ON documents USING gin(search);

CREATE TABLE passkeys (
  id           text PRIMARY KEY,            -- Credential-ID (base64url)
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key   bytea NOT NULL,              -- nur der öffentliche Schlüssel; biometrische Daten bleiben auf dem Gerät
  counter      bigint NOT NULL DEFAULT 0,
  transports   text[] NOT NULL DEFAULT '{}',
  name         text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX passkeys_user_idx ON passkeys(user_id);

CREATE TABLE webauthn_challenges (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid REFERENCES users(id) ON DELETE CASCADE,
  challenge  text NOT NULL,
  purpose    text NOT NULL,                 -- register | login
  expires_at timestamptz NOT NULL
);
