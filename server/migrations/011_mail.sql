-- 011: Umbau Etappe 5, Teil 2 – E-Mails aus einem eigenen Postfach (IMAP) übernehmen
-- Das Postfach-Passwort wird verschlüsselt gespeichert (Schlüssel MAIL_SECRET_KEY nur in deploy/.env,
-- nicht in der Datenbank und nicht in den Datenbank-Sicherungen).
CREATE TABLE mail_accounts (
  user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  host           text NOT NULL,
  port           integer NOT NULL DEFAULT 993,
  secure         boolean NOT NULL DEFAULT true,
  username       text NOT NULL,
  password_enc   text NOT NULL,
  folder         text NOT NULL DEFAULT 'INBOX',
  uidvalidity    bigint,
  last_uid       bigint NOT NULL DEFAULT 0,
  last_check_at  timestamptz,
  last_ok_at     timestamptz,
  last_error     text,
  enabled        boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mail_messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  message_id   text NOT NULL,
  from_addr    text NOT NULL DEFAULT '',
  to_addr      text NOT NULL DEFAULT '',
  subject      text NOT NULL DEFAULT '',
  sent_at      timestamptz,
  body         text NOT NULL DEFAULT '',
  skipped      text NOT NULL DEFAULT '',          -- Hinweise zu nicht übernommenen Anhängen
  status       text NOT NULL DEFAULT 'neu' CHECK (status IN ('neu', 'zugeordnet', 'verworfen')),
  case_id      uuid REFERENCES cases(id) ON DELETE SET NULL,
  note_id      uuid REFERENCES notes(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz,
  UNIQUE (user_id, message_id)
);
CREATE INDEX mail_messages_open_idx ON mail_messages(user_id, status, created_at DESC);

ALTER TABLE documents ADD COLUMN mail_id uuid REFERENCES mail_messages(id) ON DELETE SET NULL;
CREATE INDEX documents_mail_idx ON documents(mail_id) WHERE mail_id IS NOT NULL;
