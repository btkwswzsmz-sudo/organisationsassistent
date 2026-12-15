-- 012: Verworfene E-Mails auch auf dem Mailserver löschen (Wunsch Norman 15.12.2026), samt Papierkorb
ALTER TABLE mail_messages
  ADD COLUMN imap_folder text,
  ADD COLUMN imap_uidvalidity bigint,
  ADD COLUMN imap_uid bigint,
  ADD COLUMN server_delete text CHECK (server_delete IN ('offen', 'erledigt', 'fehler')),
  ADD COLUMN server_delete_error text,
  ADD COLUMN server_delete_attempts integer NOT NULL DEFAULT 0;
CREATE INDEX mail_messages_delete_idx ON mail_messages(user_id) WHERE server_delete = 'offen';
