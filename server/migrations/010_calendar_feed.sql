-- 010: Umbau Etappe 5 – Kalender-Abo (ICS) für Wiedervorlagen und Fristen
-- Der geheime Link wird nur als Hash gespeichert; er lässt sich jederzeit erneuern oder abschalten.
CREATE TABLE calendar_feeds (
  user_id       uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  detailed      boolean NOT NULL DEFAULT false,   -- false: neutrale Titel (Kalenderdienste sehen keine Inhalte)
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);
